import { describe, it, expect, vi, beforeEach } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'

/**
 * Story 5.7 AC #6 — Home.vue input validation cutover.
 * UX change : input passe de hashid 14 chars à `F-YYYY-NNNNN`.
 *
 * H-10 W95 — Mise à jour : les alert() ont été remplacés par un toast inline.
 * Les tests 5.7 assertant sur stubAlert ont été mis à jour pour asserter
 * sur le DOM [role="alert"] à la place (comportement final inchangé, UX améliorée).
 */

const mocks = vi.hoisted(() => ({
  lookupCalls: [],
  lookupResult: { invoice_number: 'F-2025-37039' },
  lookupError: null,
}))

vi.mock('../../composables/useApiClient.js', () => ({
  useApiClient: () => ({
    submitInvoiceLookupWebhook: async (payload) => {
      mocks.lookupCalls.push({ invoiceNumber: payload.invoiceNumber, email: payload.email })
      if (mocks.lookupError) throw mocks.lookupError
      return mocks.lookupResult
    },
  }),
}))

vi.mock('../../components/HeroSection.vue', () => ({
  default: { name: 'HeroSection', template: '<div class="hero-mock"/>' },
}))

import HomeView from '../Home.vue'

const $router = { push: vi.fn() }
const $route = { query: {} }

beforeEach(() => {
  mocks.lookupCalls = []
  mocks.lookupResult = { invoice_number: 'F-2025-37039' }
  mocks.lookupError = null
  $router.push.mockReset()
  $route.query = {}
})

function makeWrapper() {
  return mount(HomeView, {
    global: {
      mocks: { $router, $route },
      stubs: { HeroSection: true },
    },
  })
}

describe('Home.vue — input numéro facture cutover Story 5.7', () => {
  it('présente la déclaration et un exemple de facture groupée', () => {
    const w = makeWrapper()
    expect(w.get('h1').text()).toBe('Déclarer un problème sur un article')
    expect(w.get('button[type="submit"]').text()).toBe('Rechercher ma facture')
    expect(w.get('#invoice-hint').text()).toContain('F-2026-00001')
    expect(w.get('#invoiceNumber').attributes('placeholder')).toBeUndefined()
  })

  it.each(['#FA000171', '#IN000171'])('ouvre la sélection pour %s', async (reference) => {
    const w = makeWrapper()
    mocks.lookupResult = {
      invoice_number: reference,
      source: 'prestashop',
      line_items: [{ label: 'Pommes', quantity: 3 }],
    }
    expect(w.get('#invoice-hint').text()).toContain('#IN000123')
    await w.get('#invoiceNumber').setValue(reference)
    await w.get('#email').setValue('test@example.invalid')
    await w.get('form').trigger('submit.prevent')
    await flushPromises()
    expect(mocks.lookupCalls).toEqual([{ invoiceNumber: reference, email: 'test@example.invalid' }])
    const screen = $router.push.mock.calls[0][0]
    expect(screen.name).toBe('InvoiceDetails')
    expect(screen.query).toBeUndefined()
    expect(JSON.parse(screen.state.webhookResponse)).toEqual(mocks.lookupResult)
    w.unmount()
  })

  it('saisie F-2025-12345 valide → submit fire + router.push InvoiceDetails', async () => {
    const w = makeWrapper()
    await w.find('#invoiceNumber').setValue('F-2025-12345')
    await w.find('#email').setValue('user@example.com')
    await w.find('form').trigger('submit.prevent')
    await flushPromises()
    expect(mocks.lookupCalls.length).toBe(1)
    expect(mocks.lookupCalls[0]).toEqual({
      invoiceNumber: 'F-2025-12345',
      email: 'user@example.com',
    })
    expect($router.push).toHaveBeenCalled()
    const arg = $router.push.mock.calls[0][0]
    expect(arg.name).toBe('InvoiceDetails')
    expect(arg.query).toBeUndefined()
    expect(arg.state.invoiceNumber).toBe('F-2025-12345')
  })

  it("saisie ZF4SLLB1CU (legacy hashid) → toast d'erreur, pas de fetch", async () => {
    // H-10 W95 : alert() remplacé par toast [role="alert"]
    const w = makeWrapper()
    await w.find('#invoiceNumber').setValue('ZF4SLLB1CU')
    await w.find('#email').setValue('user@example.com')
    await w.find('form').trigger('submit.prevent')
    await flushPromises()
    expect(mocks.lookupCalls.length).toBe(0)
    const toast = w.find('[role="alert"]')
    expect(toast.exists()).toBe(true)
    expect(toast.text()).toContain('F-AAAA-NNNNN')
  })

  it("saisie F-25-X invalide → toast d'erreur", async () => {
    // H-10 W95 : alert() remplacé par toast [role="alert"]
    const w = makeWrapper()
    await w.find('#invoiceNumber').setValue('F-25-X')
    await w.find('#email').setValue('user@example.com')
    await w.find('form').trigger('submit.prevent')
    await flushPromises()
    expect(mocks.lookupCalls.length).toBe(0)
    expect(w.find('[role="alert"]').exists()).toBe(true)
  })

  it('trim + uppercase tolérés (f-2025-37039 → F-2025-37039)', async () => {
    const w = makeWrapper()
    await w.find('#invoiceNumber').setValue('  f-2025-37039  ')
    await w.find('#email').setValue('user@example.com')
    await w.find('form').trigger('submit.prevent')
    await flushPromises()
    expect(mocks.lookupCalls[0]?.invoiceNumber).toBe('F-2025-37039')
  })

  it('404 → toast "Facture ou adresse e-mail incorrecte."', async () => {
    // H-10 W95 : alert() remplacé par toast [role="alert"]
    mocks.lookupError = { response: { status: 404 } }
    const w = makeWrapper()
    await w.find('#invoiceNumber').setValue('F-2099-99999')
    await w.find('#email').setValue('user@example.com')
    await w.find('form').trigger('submit.prevent')
    await flushPromises()
    const toast = w.find('[role="alert"]')
    expect(toast.exists()).toBe(true)
    expect(toast.text()).toContain('Facture ou adresse e-mail incorrecte.')
  })

  it('429 → toast rate-limit', async () => {
    // H-10 W95 : alert() remplacé par toast [role="alert"]
    mocks.lookupError = { response: { status: 429 } }
    const w = makeWrapper()
    await w.find('#invoiceNumber').setValue('F-2025-12345')
    await w.find('#email').setValue('user@example.com')
    await w.find('form').trigger('submit.prevent')
    await flushPromises()
    const toast = w.find('[role="alert"]')
    expect(toast.exists()).toBe(true)
    expect(toast.text()).toContain('Trop de tentatives')
  })
})

describe('Home.vue — accès au suivi SAV', () => {
  it('demande un magic-link avec la destination dossier conservée et une réponse neutre', async () => {
    $route.query = { reason: 'session_expired', redirect: '/monespace/sav/42' }
    const fetchSpy = vi.spyOn(window, 'fetch').mockResolvedValue({ ok: true })
    const w = makeWrapper()
    expect(w.findAll('button.sav-primary').map((button) => button.text())).toEqual([
      'Rechercher ma facture',
    ])
    await w.find('#accessEmail').setValue('member@example.com')
    await w.find('[data-test="member-access-form"] form').trigger('submit.prevent')
    await flushPromises()

    expect(fetchSpy).toHaveBeenCalledWith(
      '/api/auth/magic-link/issue',
      expect.objectContaining({
        body: JSON.stringify({
          email: 'member@example.com',
          redirect: '/monespace/sav/42',
        }),
      })
    )
    expect(w.find('[data-test="access-message"]').text()).toContain('Si un compte existe')
    fetchSpy.mockRestore()
  })

  it('bloque une double soumission pendant la requête', async () => {
    $route.query = { reason: 'session_expired', redirect: '/monespace/sav/42' }
    let resolveFetch
    const fetchSpy = vi
      .spyOn(window, 'fetch')
      .mockImplementation(() => new Promise((resolve) => (resolveFetch = resolve)))
    const w = makeWrapper()
    await w.find('#accessEmail').setValue('member@example.com')
    const form = w.find('[data-test="member-access-form"] form')
    await form.trigger('submit.prevent')
    await form.trigger('submit.prevent')

    expect(fetchSpy).toHaveBeenCalledTimes(1)
    expect(w.find('[data-test="member-access-form"] button').attributes('disabled')).toBeDefined()
    resolveFetch({ ok: true })
    await flushPromises()
    fetchSpy.mockRestore()
  })

  it('réactive le formulaire et affiche une erreur générique si la demande échoue', async () => {
    $route.query = { reason: 'session_expired', redirect: '/monespace/sav/42' }
    const fetchSpy = vi.spyOn(window, 'fetch').mockResolvedValue({ ok: false })
    const w = makeWrapper()
    await w.find('#accessEmail').setValue('  member@example.com  ')
    await w.find('[data-test="member-access-form"] form').trigger('submit.prevent')
    await flushPromises()

    const request = fetchSpy.mock.calls[0][1]
    expect(JSON.parse(request.body).email).toBe('member@example.com')
    expect(w.find('[data-test="access-message"]').text()).toContain('réessayer')
    expect(w.find('[data-test="member-access-form"] button').attributes('disabled')).toBeUndefined()
    fetchSpy.mockRestore()
  })
})
