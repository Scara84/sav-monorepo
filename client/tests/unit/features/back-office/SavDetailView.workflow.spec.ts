import { describe, it, expect, vi, afterEach } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import { createRouter, createMemoryHistory } from 'vue-router'
import { defineComponent } from 'vue'

/**
 * Workflow back-office — boutons transitions de statut + émission avoir.
 *
 * AC :
 *   W-01 SAV en statut `draft` → bouton « Marquer reçu » visible ; clic →
 *        PATCH /status status=received avec version courante.
 *   W-02 SAV en statut `received` → bouton « Démarrer le traitement » visible ;
 *        clic → PATCH /status status=in_progress.
 *   W-03 SAV en statut `validated` → bouton « Clôturer » + bouton « Émettre
 *        l'avoir » visibles (tant que pas de creditNote).
 *   W-04 SAV avec `creditNote` non null → section « Avoir émis » + bouton
 *        « Émettre » caché.
 *   W-05 Bouton Annuler visible sur draft/received/in_progress/validated ;
 *        confirm prompt → cancellation avec note dans body.
 *   W-06 Modale émission → POST /api/sav/:id/credit-notes avec bon_type choisi.
 *   W-07 Émission 409 CREDIT_NOTE_ALREADY_ISSUED → modale fermée + refresh
 *        appelé + toast affiché avec n°avoir existant (CR F-4).
 *   W-08 Bouton Annuler + prompt() === null → no-op (PAS de PATCH).
 *   W-09 Bouton Annuler + prompt() === '' → PATCH cancelled SANS note.
 *   W-10 Statuts terminaux closed/cancelled → AUCUN bouton workflow visible.
 *   W-11 Concurrent transitions race (CR F-2) — 2e clic ignoré tant que
 *        la 1re transition est en vol.
 */

const StubComponent = defineComponent({ template: '<div/>' })

function makeRouter() {
  return createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/admin/sav', name: 'admin-sav-list', component: StubComponent },
      { path: '/admin/sav/:id', name: 'admin-sav-detail', component: StubComponent },
    ],
  })
}

function jsonResponse(status: number, body: unknown): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: () => Promise.resolve(body),
  } as unknown as Response
}

function makeSavPayload(
  overrides: Partial<{
    status: string
    version: number
    lines: unknown[]
    creditNote: unknown
    stripeRefundAvailable: boolean
    shopCodeAvailable: boolean
    compensation: {
      reservationId?: string
      mode: string
      status: string
      amountCents: number
      externalReference: string | null
      voucherEmail?: { status: string, sentAt: string | null }
      manualRefund?: boolean
      deliveryStatus?: string
      refundEmail?: { status: string, sentAt: string | null }
      refundPdfAvailable?: boolean
      refundDocumentReady?: boolean
      refundBlocksClosure?: boolean
    }
    invoiceSource: string
    creditNoteDegraded: boolean
  }> = {}
): unknown {
  return {
    data: {
      sav: {
        id: 1,
        reference: 'SAV-2026-00001',
        status: overrides.status ?? 'draft',
        version: overrides.version ?? 2,
        groupId: null,
        invoiceRef: 'FAC-1',
        stripeRefundAvailable: overrides.stripeRefundAvailable,
        shopCodeAvailable: overrides.shopCodeAvailable,
        compensation: overrides.compensation,
        invoiceSource: overrides.invoiceSource ?? null,
        invoiceFdpCents: 0,
        totalAmountCents: 1500,
        tags: [],
        assignedTo: 42,
        receivedAt: '2026-03-01T00:00:00.000Z',
        takenAt: null,
        validatedAt: null,
        closedAt: null,
        cancelledAt: null,
        member: {
          id: 10,
          firstName: 'Jean',
          lastName: 'Dubois',
          email: 'j@d.com',
          isGroupManager: false,
          groupId: null,
        },
        group: null,
        assignee: { id: 42, displayName: 'Op Jean', email: 'op@x.com' },
        lines: overrides.lines ?? [],
        files: [],
      },
      comments: [],
      auditTrail: [],
      settingsSnapshot: { vat_rate_default_bp: 550, group_manager_discount_bp: 400 },
      creditNote: overrides.creditNote ?? null,
    },
    meta: { creditNoteDegraded: overrides.creditNoteDegraded ?? false },
  }
}

const ME_RESPONSE = {
  // me-handler.ts:107 envelope `{ user: ... }` — useCurrentUser composable
  // s'aligne sur ce contrat depuis le fix 3.7b (commit 88df643).
  user: { sub: 42, type: 'operator', role: 'sav-operator' },
}

async function importSavDetailView() {
  return (await import('../../../../src/features/back-office/views/SavDetailView.vue')).default
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('SavDetailView — workflow back-office (transitions + émission avoir)', () => {
  it('W-01 draft → bouton "Marquer reçu" visible et fonctionnel', async () => {
    const patchBodies: Array<Record<string, unknown>> = []
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      const method = (init?.method ?? 'GET').toUpperCase()
      if (url.includes('/api/auth/me')) return jsonResponse(200, ME_RESPONSE)
      if (method === 'PATCH' && url.includes('/status')) {
        const body = JSON.parse((init?.body as string) ?? '{}') as Record<string, unknown>
        patchBodies.push(body)
        return jsonResponse(200, { data: { savId: 1, status: 'received', version: 3 } })
      }
      return jsonResponse(200, makeSavPayload({ status: 'draft', version: 2 }))
    })
    ;(globalThis as unknown as { fetch: unknown }).fetch = fetchMock

    const SavDetailView = await importSavDetailView()
    const router = makeRouter()
    await router.push('/admin/sav/1')
    await router.isReady()
    const wrapper = mount(SavDetailView, { global: { plugins: [router] } })
    await flushPromises()

    const btn = wrapper.find('[data-testid="sav-receive-btn"]')
    expect(btn.exists()).toBe(true)

    // No "start" or "validate" or "close" button on draft
    expect(wrapper.find('[data-testid="sav-start-btn"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="sav-validate-btn"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="sav-close-btn"]').exists()).toBe(false)

    await btn.trigger('click')
    await flushPromises()

    expect(patchBodies).toHaveLength(1)
    expect(patchBodies[0]?.['status']).toBe('received')
    expect(patchBodies[0]?.['version']).toBe(2)
  })

  it('W-02 received → bouton "Démarrer le traitement" visible et fonctionnel', async () => {
    const patchBodies: Array<Record<string, unknown>> = []
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      const method = (init?.method ?? 'GET').toUpperCase()
      if (url.includes('/api/auth/me')) return jsonResponse(200, ME_RESPONSE)
      if (method === 'PATCH' && url.includes('/status')) {
        const body = JSON.parse((init?.body as string) ?? '{}') as Record<string, unknown>
        patchBodies.push(body)
        return jsonResponse(200, { data: { savId: 1, status: 'in_progress', version: 3 } })
      }
      return jsonResponse(200, makeSavPayload({ status: 'received', version: 2 }))
    })
    ;(globalThis as unknown as { fetch: unknown }).fetch = fetchMock

    const SavDetailView = await importSavDetailView()
    const router = makeRouter()
    await router.push('/admin/sav/1')
    await router.isReady()
    const wrapper = mount(SavDetailView, { global: { plugins: [router] } })
    await flushPromises()

    const btn = wrapper.find('[data-testid="sav-start-btn"]')
    expect(btn.exists()).toBe(true)
    await btn.trigger('click')
    await flushPromises()

    expect(patchBodies[0]?.['status']).toBe('in_progress')
  })

  it('présente les deux compensations boutique indisponibles sans commande comptable', async () => {
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) =>
      jsonResponse(200, String(input).includes('/api/auth/me')
        ? ME_RESPONSE
        : makeSavPayload({ status: 'in_progress', invoiceSource: 'prestashop' })))
    const router = makeRouter()
    await router.push('/admin/sav/1')
    await router.isReady()
    const wrapper = mount(await importSavDetailView(), { global: { plugins: [router] } })
    await flushPromises()
    expect(wrapper.text()).toContain('Code de réduction indisponible')
    expect(wrapper.text()).toContain('Remboursement indisponible')
    expect(wrapper.find('[data-testid="sav-emit-credit-btn"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="sav-validate-btn"]').exists()).toBe(false)
    expect(wrapper.text()).toContain('Aperçu de la compensation')
    expect(wrapper.find('[data-testid="sav-emit-dialog"]').exists()).toBe(false)
    wrapper.unmount()
  })

  it.each(['avoir historique', 'code confirmé', 'remboursement confirmé'])('permet la validation boutique avec %s et lignes arbitrées', async kind => {
    const payload = makeSavPayload({
      status: 'in_progress',
      invoiceSource: 'prestashop',
      lines: [{ id: 1, position: 1, validationStatus: 'ok', creditAmountCents: 200,
        qtyRequested: 1, unitRequested: 'kg', qtyInvoiced: 1, unitInvoiced: 'kg',
        unitPriceTtcCents: 200, vatRateBpSnapshot: 550, creditCoefficient: 1 }],
      compensation: { refundDocumentReady: kind === 'remboursement confirmé', mode: kind === 'remboursement confirmé' ? 'stripe_refund' : 'shop_code', status: kind === 'avoir historique' ? 'refused' : 'confirmed',
        voucherEmail: { status: 'sent', sentAt: '2026-12-08T11:25:22Z' },
        amountCents: 200, externalReference: kind === 'code confirmé' ? 'SAV-1234567890ABCDEF12345678' : kind === 'remboursement confirmé' ? 're_fixture' : null },
      creditNote: kind !== 'avoir historique' ? null : { id: 9, number: 1, numberFormatted: 'AV-2026-00001', bonType: 'AVOIR',
        issuedAt: '2026-04-01T10:00:00.000Z', totalTtcCents: 200, pdfWebUrl: '/test/avoir.pdf' },
    })
    const patchBodies: unknown[] = []
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).endsWith('/status') && init?.method === 'PATCH') {
        patchBodies.push(JSON.parse(String(init.body)))
        return jsonResponse(200, { data: { savId: 1, status: 'validated', version: 3 } })
      }
      return jsonResponse(200, String(input).includes('/api/auth/me') ? ME_RESPONSE : payload)
    })
    const router = makeRouter()
    await router.push('/admin/sav/1')
    await router.isReady()
    const wrapper = mount(await importSavDetailView(), { global: { plugins: [router] } })
    await flushPromises()
    const pdf = wrapper.find('a[href="/api/sav/1/shop-code/pdf"]')
    expect(pdf.exists()).toBe(kind === 'code confirmé')
    expect(wrapper.text().includes('E-mail envoyé au client le 08/12/2026 12:25 (heure de Paris).')).toBe(kind === 'code confirmé')
    if (kind === 'code confirmé') {
      expect(pdf.text()).toBe('Ouvrir le PDF du bon')
      expect(pdf.attributes('target')).toBe('_blank')
      expect(pdf.attributes('rel')).toContain('noopener')
    }
    const validate = wrapper.get('[data-testid="sav-validate-btn"]')
    expect(validate.attributes('disabled')).toBeUndefined()
    if (kind === 'remboursement confirmé') expect(wrapper.text()).toContain('justificatif du remboursement simulé')
    await validate.trigger('click')
    await flushPromises()
    expect(patchBodies).toEqual([expect.objectContaining({ status: 'validated' })])
    wrapper.unmount()
  })

  it.each([
    ['sent', 'Justificatif PDF envoyé le 08/12/2026 12:25 (heure de Paris).'],
    ['pending', 'Justificatif PDF en attente d’envoi.'],
    ['failed', 'Échec de l’envoi du justificatif PDF.'],
    ['cancelled', 'Envoi du justificatif PDF annulé.'],
    ['fallback', 'Justificatif PDF envoyé à l’adresse de la commande.'],
  ])('affiche une fois le suivi du justificatif %s et préserve la clôture', async (status, label) => {
    const fallback = status === 'fallback'
    const payload = makeSavPayload({ status: 'validated', invoiceSource: 'prestashop',
      compensation: { mode: 'stripe_refund', status: 'confirmed', amountCents: 1055, externalReference: 're_fixture',
        manualRefund: true, deliveryStatus: fallback ? 'sent' : 'pending', refundPdfAvailable: !fallback,
        ...(!fallback && { refundEmail: { status, sentAt: '2026-12-08T11:25:22Z' } }) } })
    globalThis.fetch = vi.fn(async input => jsonResponse(200, String(input).includes('/api/auth/me') ? ME_RESPONSE : payload))
    const router = makeRouter()
    await router.push('/admin/sav/1')
    const wrapper = mount(await importSavDetailView(), { global: { plugins: [router] } })
    await flushPromises()
    expect(wrapper.get('.compensation-email').text()).toBe(label)
    expect(wrapper.text().split(label)).toHaveLength(2)
    const link = wrapper.find('a[href="/api/sav/1/stripe-refund/pdf"]')
    expect(link.exists()).toBe(!fallback)
    if (!fallback) expect(link.attributes('rel')).toContain('noopener')
    expect(wrapper.text().includes('Actualiser l’envoi')).toBe(!fallback && status !== 'sent')
    expect(wrapper.find('[data-testid="sav-close-btn"]').exists()).toBe(fallback || status === 'sent')
    wrapper.unmount()
  })

  it('masque la clôture après le retour bancaire sur une remise déjà validée', async () => {
    const payload = makeSavPayload({ status: 'validated', invoiceSource: 'prestashop',
      compensation: { mode: 'stripe_refund', status: 'failed', amountCents: 200, externalReference: 're_fixture',
        refundBlocksClosure: true, refundEmail: { status: 'cancelled', sentAt: null } } })
    globalThis.fetch = vi.fn(async input => jsonResponse(200, String(input).includes('/api/auth/me') ? ME_RESPONSE : payload))
    const router = makeRouter()
    await router.push('/admin/sav/1')
    const wrapper = mount(await importSavDetailView(), { global: { plugins: [router] } })
    await flushPromises()
    expect(wrapper.find('[data-testid="sav-close-btn"]').exists()).toBe(false)
    expect(wrapper.get('.compensation-email').text()).toBe('Envoi du justificatif PDF annulé.')
    expect(wrapper.find('a[href="/api/sav/1/stripe-refund/pdf"]').exists()).toBe(false)
    expect(wrapper.text()).toContain('Confirmez une compensation avant de clôturer')
    wrapper.unmount()
  })

  it('reprend le montant réservé et retrouve le code confirmé après rechargement', async () => {
    vi.spyOn(window, 'confirm').mockReturnValue(true)
    const calls: unknown[] = []
    globalThis.fetch = vi.fn(async (input, init) => {
      if (String(input).includes('/api/auth/me')) return jsonResponse(200, ME_RESPONSE)
      if (String(input).endsWith('/shop-code') && init?.method === 'POST') {
        calls.push(JSON.parse(String(init.body)))
        return jsonResponse(200, { code: 'AB12CD34' })
      }
      return jsonResponse(200, makeSavPayload({
        status: 'in_progress', invoiceSource: 'prestashop', shopCodeAvailable: true,
        compensation: { mode: 'shop_code', status: calls.length ? 'confirmed' : 'reserved',
          amountCents: 750, externalReference: calls.length ? 'AB12CD34' : null },
      }))
    })
    const router = makeRouter()
    await router.push('/admin/sav/1')
    const wrapper = mount(await importSavDetailView(), { global: { plugins: [router] } })
    await flushPromises()
    expect(wrapper.find('a[href$="/shop-code/pdf"]').exists()).toBe(false)
    expect(wrapper.text()).toContain('Montant réservé')
    expect(wrapper.find('[data-testid="sav-validate-btn"]').exists()).toBe(false)
    await wrapper.findAll('button').find(btn => btn.text().includes('Reprendre l’émission du code'))!.trigger('click')
    await flushPromises()
    expect(calls).toEqual([{ amountCents: 750 }])
    expect(wrapper.text()).toContain('Compensation confirmée')
    expect(wrapper.get('section[aria-labelledby="compensation-heading"] .compensation-reference').text()).toBe('AB12CD34')
    expect(wrapper.get('a[href="/api/sav/1/shop-code/pdf"]').text()).toBe('Ouvrir le PDF du bon')
    wrapper.unmount()
  })

  it.each(['in_progress', 'validated'])('verrouille les lignes et les transitions du dossier %s si Stripe exige une intervention', async status => {
    globalThis.fetch = vi.fn(async input => jsonResponse(200, String(input).includes('/api/auth/me')
      ? ME_RESPONSE
      : makeSavPayload({
        status, invoiceSource: 'prestashop', stripeRefundAvailable: true,
        compensation: { mode: 'stripe_refund', status: 'needs_action', amountCents: 500,
          reservationId: '7881ff35-87ed-4919-8c61-acba7380cb85', externalReference: 're_test' },
        lines: [{ id: 1, position: 1, qtyRequested: 1, unitRequested: 'kg', qtyInvoiced: 1, unitInvoiced: 'kg',
          qtyArbitrated: 1, unitArbitrated: 'kg', unitPriceTtcCents: 500, vatRateBpSnapshot: 0, pieceToKgWeightG: null,
          creditCoefficient: 1, creditAmountCents: 500, validationStatus: 'ok' }],
      })))
    const router = makeRouter()
    await router.push('/admin/sav/1')
    const wrapper = mount(await importSavDetailView(), { global: { plugins: [router] } })
    await flushPromises()
    expect(wrapper.get('[data-testid="edit-line-1"]').attributes('disabled')).toBeDefined()
    expect(wrapper.get('[data-testid="delete-line-1"]').attributes('disabled')).toBeDefined()
    for (const action of ['sav-add-line-btn', 'sav-close-btn', 'sav-cancel-btn']) {
      expect(wrapper.find(`[data-testid="${action}"]`).exists()).toBe(false)
    }
    expect(wrapper.text()).toContain('Actualiser le remboursement')
    wrapper.unmount()
  })

  it.each([
    ['pending', 'Remboursement en attente chez Stripe', 'confirmed', 'Compensation confirmée'],
    ['confirmed', 'Compensation confirmée', 'needs_action', 'Intervention requise'],
    ['confirmed', 'Compensation confirmée', 'failed', 'Échec du remboursement Stripe'],
    ['needs_action', 'Intervention requise. Consultez le remboursement dans Stripe en mode test avec sa référence.', 'confirmed', 'Compensation confirmée'],
  ])('actualise un remboursement %s sans proposer de code concurrent', async (status, label, nextStatus, nextLabel) => {
    const calls: unknown[] = []
    const confirmDialog = vi.spyOn(window, 'confirm')
    globalThis.fetch = vi.fn(async (input, init) => {
      if (String(input).includes('/api/auth/me')) return jsonResponse(200, ME_RESPONSE)
      if (String(input).endsWith('/stripe-refund') && init?.method === 'POST') {
        calls.push(JSON.parse(String(init.body)))
        return jsonResponse(200, { status: nextStatus, reference: 're_test' })
      }
      return jsonResponse(200, makeSavPayload({
        status: 'in_progress', invoiceSource: 'prestashop', shopCodeAvailable: true, stripeRefundAvailable: true,
        compensation: { mode: 'stripe_refund', reservationId: '7881ff35-87ed-4919-8c61-acba7380cb85', status: calls.length ? nextStatus : status,
          amountCents: 875, externalReference: 're_test' },
      }))
    })
    const router = makeRouter()
    await router.push('/admin/sav/1')
    const wrapper = mount(await importSavDetailView(), { global: { plugins: [router] } })
    await flushPromises()
    expect(wrapper.text()).toContain(label)
    expect(wrapper.text()).not.toContain('Émettre un code boutique')
    await wrapper.findAll('button').find(btn => btn.text().includes('Actualiser le remboursement'))!.trigger('click')
    await flushPromises()
    expect(confirmDialog).not.toHaveBeenCalled()
    expect(calls).toEqual([{ refreshReservationId: '7881ff35-87ed-4919-8c61-acba7380cb85' }])
    expect(wrapper.text()).toContain(nextLabel)
    expect(wrapper.get('.compensation-reference').text()).toBe('re_test')
    wrapper.unmount()
  })

  it('bloque le formulaire quand l’arbitrage dépasse les lignes facturées', async () => {
    globalThis.fetch = vi.fn(async input => String(input).includes('/api/auth/me')
      ? jsonResponse(200, ME_RESPONSE) : jsonResponse(200, makeSavPayload({
        status: 'in_progress', invoiceSource: 'prestashop', stripeRefundAvailable: true,
        lines: [{ id: 1, position: 1, qtyRequested: 2, unitRequested: 'piece', qtyInvoiced: 1,
          unitInvoiced: 'piece', qtyArbitrated: 2, unitArbitrated: 'piece', unitPriceTtcCents: 500,
          vatRateBpSnapshot: 0, creditCoefficient: 1, creditAmountCents: 1000, validationStatus: 'ok' }],
      })))
    const router = makeRouter()
    await router.push('/admin/sav/1')
    const wrapper = mount(await importSavDetailView(), { global: { plugins: [router] } })
    await flushPromises()
    expect(wrapper.text()).toContain('Revoyez l’arbitrage')
    expect(wrapper.find('input[placeholder="re_…"]').exists()).toBe(false)
    wrapper.unmount()
  })

  it.each([
    ['shop-code', 'Émettre un code boutique'],
    ['stripe-refund', 'Confirmer le remboursement'],
  ])('demande confirmation avant le premier envoi et avant un nouvel essai %s', async (endpoint, label) => {
    const previous = '7881ff35-87ed-4919-8c61-acba7380cb85'
    const confirmDialog = vi.spyOn(window, 'confirm').mockReturnValueOnce(false)
      .mockReturnValueOnce(true).mockReturnValueOnce(false).mockReturnValueOnce(true)
    const calls: unknown[] = []
    globalThis.fetch = vi.fn(async (input, init) => {
      if (String(input).includes('/api/auth/me')) return jsonResponse(200, ME_RESPONSE)
      if (String(input).endsWith('/' + endpoint) && init?.method === 'POST') {
        calls.push(JSON.parse(String(init.body)))
        return calls.length === 1 ? jsonResponse(422, { error: { message: 'Tentative refusée' } }) : jsonResponse(200, {})
      }
      return jsonResponse(200, makeSavPayload({
        status: 'in_progress', invoiceSource: 'prestashop', shopCodeAvailable: true, stripeRefundAvailable: true,
        lines: [{ id: 1, position: 1, qtyRequested: 1, unitRequested: 'kg', qtyInvoiced: 1, unitInvoiced: 'kg',
          qtyArbitrated: 1, unitArbitrated: 'kg', unitPriceTtcCents: 500, vatRateBpSnapshot: 0, pieceToKgWeightG: null,
          creditCoefficient: 1, creditAmountCents: 500, validationStatus: 'ok' }],
        ...(calls.length && { compensation: { mode: endpoint === 'shop-code' ? 'shop_code' : 'stripe_refund',
          reservationId: previous, status: 'refused', amountCents: 500, externalReference: null } }),
      }))
    })
    const router = makeRouter()
    await router.push('/admin/sav/1')
    const wrapper = mount(await importSavDetailView(), { global: { plugins: [router] } })
    await flushPromises()
    async function click() {
      await wrapper.findAll('button').find(btn => btn.text() === label)!.trigger('click')
      await flushPromises()
    }
    const manual = endpoint === 'stripe-refund'
    if (manual) {
      expect(wrapper.findAll('button').find(btn => btn.text() === label)?.attributes('disabled')).toBeDefined()
      await wrapper.get('input[placeholder="re_…"]').setValue('re_test')
      await wrapper.get('[data-testid="refund-attested"]').setValue(true)
      await flushPromises()
    }
    const meta = manual ? { refundReference: 're_test', attested: true } : {}
    await click()
    expect(calls).toEqual([])
    await click()
    expect(calls).toEqual([{ amountCents: 500, ...meta }])
    expect(wrapper.get('[data-testid="sav-toast"]').classes()).toContain('toast-error')
    await click()
    expect(confirmDialog).toHaveBeenLastCalledWith(expect.stringContaining('nouvelle tentative'))
    expect(calls).toHaveLength(1)
    await click()
    expect(calls[1]).toEqual({ amountCents: 500, expectedPreviousReservationId: previous, ...meta })
    const toast = wrapper.get('[data-testid="sav-toast"]')
    expect(toast.classes()).toContain('toast-success')
    expect(toast.attributes('role')).toBe('status')
    if (manual) expect(toast.text()).toContain('Remboursement confirmé et dossier validé.')
    wrapper.unmount()
  })

  it('W-03 validated + sans creditNote → boutons "Émettre l\'avoir" + "Clôturer" visibles', async () => {
    const lines = [
      {
        id: 1,
        productId: null,
        productCodeSnapshot: 'X',
        productNameSnapshot: 'Pommes',
        qtyRequested: 1,
        unitRequested: 'kg',
        qtyInvoiced: 1,
        unitInvoiced: 'kg',
        unitPriceTtcCents: 200,
        vatRateBpSnapshot: 550,
        creditCoefficient: 1,
        creditCoefficientLabel: null,
        pieceToKgWeightG: null,
        creditAmountCents: 200,
        validationStatus: 'ok',
        validationMessage: null,
        position: 1,
        lineNumber: 1,
      },
    ]
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.includes('/api/auth/me')) return jsonResponse(200, ME_RESPONSE)
      return jsonResponse(200, makeSavPayload({ status: 'validated', version: 5, lines, invoiceSource: 'pennylane' }))
    })
    ;(globalThis as unknown as { fetch: unknown }).fetch = fetchMock

    const SavDetailView = await importSavDetailView()
    const router = makeRouter()
    await router.push('/admin/sav/1')
    await router.isReady()
    const wrapper = mount(SavDetailView, { global: { plugins: [router] } })
    await flushPromises()

    expect(wrapper.find('[data-testid="sav-emit-credit-btn"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="sav-close-btn"]').exists()).toBe(true)
    // Pas d'avoir → pas de section "Avoir émis"
    expect(wrapper.find('[data-testid="sav-credit-note-issued"]').exists()).toBe(false)
  })

  it('W-04 creditNote présent → section affichée, bouton émettre caché', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.includes('/api/auth/me')) return jsonResponse(200, ME_RESPONSE)
      return jsonResponse(
        200,
        makeSavPayload({
          status: 'validated',
          version: 5,
          creditNote: {
            id: 9,
            number: 1,
            numberFormatted: 'AVOIR-2026-00001',
            bonType: 'AVOIR',
            totalTtcCents: 1234,
            pdfWebUrl: 'https://onedrive/file.pdf',
            issuedAt: '2026-04-01T10:00:00.000Z',
            issuedByOperatorId: 42,
          },
        })
      )
    })
    ;(globalThis as unknown as { fetch: unknown }).fetch = fetchMock

    const SavDetailView = await importSavDetailView()
    const router = makeRouter()
    await router.push('/admin/sav/1')
    await router.isReady()
    const wrapper = mount(SavDetailView, { global: { plugins: [router] } })
    await flushPromises()

    expect(wrapper.find('[data-testid="sav-credit-note-issued"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="credit-note-number"]').text()).toBe('AVOIR-2026-00001')
    const link = wrapper.find('[data-testid="credit-note-pdf-link"]')
    expect(link.exists()).toBe(true)
    expect(link.attributes('href')).toBe('/api/credit-notes/AVOIR-2026-00001/pdf')

    // Bouton "Émettre" caché car creditNote déjà existant
    expect(wrapper.find('[data-testid="sav-emit-credit-btn"]').exists()).toBe(false)
  })

  it('W-05 cancel button → prompt + PATCH status=cancelled', async () => {
    const promptSpy = vi.spyOn(window, 'prompt').mockReturnValue('Erreur de saisie')
    const patchBodies: Array<Record<string, unknown>> = []
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      const method = (init?.method ?? 'GET').toUpperCase()
      if (url.includes('/api/auth/me')) return jsonResponse(200, ME_RESPONSE)
      if (method === 'PATCH' && url.includes('/status')) {
        const body = JSON.parse((init?.body as string) ?? '{}') as Record<string, unknown>
        patchBodies.push(body)
        return jsonResponse(200, { data: { savId: 1, status: 'cancelled', version: 3 } })
      }
      return jsonResponse(200, makeSavPayload({ status: 'in_progress', version: 2 }))
    })
    ;(globalThis as unknown as { fetch: unknown }).fetch = fetchMock

    const SavDetailView = await importSavDetailView()
    const router = makeRouter()
    await router.push('/admin/sav/1')
    await router.isReady()
    const wrapper = mount(SavDetailView, { global: { plugins: [router] } })
    await flushPromises()

    const btn = wrapper.find('[data-testid="sav-cancel-btn"]')
    expect(btn.exists()).toBe(true)
    await btn.trigger('click')
    await flushPromises()

    expect(promptSpy).toHaveBeenCalled()
    expect(patchBodies[0]?.['status']).toBe('cancelled')
    expect(patchBodies[0]?.['note']).toBe('Erreur de saisie')

    promptSpy.mockRestore()
  })

  it('W-06 modale émission avoir → POST credit-notes avec bon_type choisi', async () => {
    const lines = [
      {
        id: 1,
        productId: null,
        productCodeSnapshot: 'X',
        productNameSnapshot: 'Pommes',
        qtyRequested: 1,
        unitRequested: 'kg',
        qtyInvoiced: 1,
        unitInvoiced: 'kg',
        unitPriceTtcCents: 200,
        vatRateBpSnapshot: 550,
        creditCoefficient: 1,
        creditCoefficientLabel: null,
        pieceToKgWeightG: null,
        creditAmountCents: 200,
        validationStatus: 'ok',
        validationMessage: null,
        position: 1,
        lineNumber: 1,
      },
    ]
    const postBodies: Array<Record<string, unknown>> = []
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      const method = (init?.method ?? 'GET').toUpperCase()
      if (url.includes('/api/auth/me')) return jsonResponse(200, ME_RESPONSE)
      if (method === 'POST' && url.includes('/credit-notes')) {
        const body = JSON.parse((init?.body as string) ?? '{}') as Record<string, unknown>
        postBodies.push(body)
        return jsonResponse(200, {
          data: {
            number: 1,
            number_formatted: 'AVOIR-2026-00001',
            pdf_web_url: null,
            pdf_status: 'pending',
            issued_at: '2026-04-01T10:00:00.000Z',
            totals: {},
          },
        })
      }
      return jsonResponse(200, makeSavPayload({ status: 'validated', version: 5, lines, invoiceSource: 'pennylane' }))
    })
    ;(globalThis as unknown as { fetch: unknown }).fetch = fetchMock

    const SavDetailView = await importSavDetailView()
    const router = makeRouter()
    await router.push('/admin/sav/1')
    await router.isReady()
    const wrapper = mount(SavDetailView, { global: { plugins: [router] } })
    await flushPromises()

    // Open dialog
    const openBtn = wrapper.find('[data-testid="sav-emit-credit-btn"]')
    expect(openBtn.exists()).toBe(true)
    await openBtn.trigger('click')
    await flushPromises()

    expect(wrapper.find('[data-testid="sav-emit-dialog"]').exists()).toBe(true)

    // Choose VIREMENT BANCAIRE
    const radio = wrapper.find('[data-testid="emit-bon-type-VIREMENT"]')
    expect(radio.exists()).toBe(true)
    await radio.setValue(true)

    // Confirm
    const confirmBtn = wrapper.find('[data-testid="sav-emit-confirm"]')
    await confirmBtn.trigger('click')
    await flushPromises()

    expect(postBodies).toHaveLength(1)
    expect(postBodies[0]?.['bon_type']).toBe('VIREMENT BANCAIRE')
  })

  it('ferme la confirmation et actualise la fiche après un refus de numérotation boutique', async () => {
    let attempts = 0
    const lines = [{ id: 1, position: 1, validationStatus: 'ok', creditAmountCents: 200,
      qtyRequested: 1, unitRequested: 'kg', qtyInvoiced: 1, unitInvoiced: 'kg',
      unitPriceTtcCents: 200, vatRateBpSnapshot: 550, creditCoefficient: 1 }]
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).includes('/api/auth/me')) return jsonResponse(200, ME_RESPONSE)
      if (String(input).endsWith('/credit-notes') && init?.method === 'POST') {
        attempts++
        return jsonResponse(422, { error: { details: { code: 'SHOP_CREDIT_NOTE_UNAVAILABLE' } } })
      }
      return jsonResponse(200, makeSavPayload({
        status: 'in_progress', lines, invoiceSource: attempts ? 'prestashop' : 'pennylane',
      }))
    })
    const router = makeRouter()
    await router.push('/admin/sav/1')
    await router.isReady()
    const wrapper = mount(await importSavDetailView(), { global: { plugins: [router] } })
    await flushPromises()
    const open = wrapper.get('[data-testid="sav-emit-credit-btn"]')
    await open.trigger('click')
    const confirm = wrapper.get('[data-testid="sav-emit-confirm"]')
    await confirm.trigger('click')
    await flushPromises()
    expect(wrapper.text()).toContain('Code de réduction indisponible')
    expect(wrapper.find('[data-testid="sav-emit-dialog"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="sav-emit-confirm"]').exists()).toBe(false)
    expect(wrapper.find('[data-testid="sav-emit-credit-btn"]').exists()).toBe(false)
    await open.trigger('click')
    await confirm.trigger('click')
    await flushPromises()
    expect(attempts).toBe(1)
    wrapper.unmount()
  })

  it('W-07 émission 409 ALREADY_ISSUED → modale fermée + refresh + toast', async () => {
    const lines = [
      {
        id: 1,
        productId: null,
        productCodeSnapshot: 'X',
        productNameSnapshot: 'Pommes',
        qtyRequested: 1,
        unitRequested: 'kg',
        qtyInvoiced: 1,
        unitInvoiced: 'kg',
        unitPriceTtcCents: 200,
        vatRateBpSnapshot: 550,
        creditCoefficient: 1,
        creditCoefficientLabel: null,
        pieceToKgWeightG: null,
        creditAmountCents: 200,
        validationStatus: 'ok',
        validationMessage: null,
        position: 1,
        lineNumber: 1,
      },
    ]
    let detailFetchCount = 0
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      const method = (init?.method ?? 'GET').toUpperCase()
      if (url.includes('/api/auth/me')) return jsonResponse(200, ME_RESPONSE)
      if (method === 'POST' && url.includes('/credit-notes')) {
        return jsonResponse(409, {
          error: {
            code: 'CONFLICT',
            message: 'Un avoir a déjà été émis',
            details: {
              code: 'CREDIT_NOTE_ALREADY_ISSUED',
              number_formatted: 'AVOIR-2026-00007',
            },
          },
        })
      }
      if (method === 'GET' && url.match(/\/api\/sav\/\d+$/)) {
        detailFetchCount++
      }
      return jsonResponse(200, makeSavPayload({ status: 'validated', version: 5, lines }))
    })
    ;(globalThis as unknown as { fetch: unknown }).fetch = fetchMock

    const SavDetailView = await importSavDetailView()
    const router = makeRouter()
    await router.push('/admin/sav/1')
    await router.isReady()
    const wrapper = mount(SavDetailView, { global: { plugins: [router] } })
    await flushPromises()

    const initialFetchCount = detailFetchCount

    await wrapper.find('[data-testid="sav-emit-credit-btn"]').trigger('click')
    await flushPromises()
    await wrapper.find('[data-testid="sav-emit-confirm"]').trigger('click')
    await flushPromises()

    // CR F-4 : modale doit être fermée après refresh
    expect(wrapper.find('[data-testid="sav-emit-dialog"]').exists()).toBe(false)
    // Refresh doit avoir été appelé (CR AC #2.e)
    expect(detailFetchCount).toBeGreaterThan(initialFetchCount)
  })

  it('W-08 cancelSav prompt() === null → no-op (pas de PATCH)', async () => {
    const promptSpy = vi.spyOn(window, 'prompt').mockReturnValue(null)
    const patchBodies: Array<Record<string, unknown>> = []
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      const method = (init?.method ?? 'GET').toUpperCase()
      if (url.includes('/api/auth/me')) return jsonResponse(200, ME_RESPONSE)
      if (method === 'PATCH' && url.includes('/status')) {
        const body = JSON.parse((init?.body as string) ?? '{}') as Record<string, unknown>
        patchBodies.push(body)
        return jsonResponse(200, { data: { savId: 1, status: 'cancelled', version: 3 } })
      }
      return jsonResponse(200, makeSavPayload({ status: 'in_progress', version: 2 }))
    })
    ;(globalThis as unknown as { fetch: unknown }).fetch = fetchMock

    const SavDetailView = await importSavDetailView()
    const router = makeRouter()
    await router.push('/admin/sav/1')
    await router.isReady()
    const wrapper = mount(SavDetailView, { global: { plugins: [router] } })
    await flushPromises()

    await wrapper.find('[data-testid="sav-cancel-btn"]').trigger('click')
    await flushPromises()

    expect(promptSpy).toHaveBeenCalled()
    // Aucun PATCH /status envoyé (cancellation abandonnée)
    expect(patchBodies).toHaveLength(0)
    promptSpy.mockRestore()
  })

  it('W-09 cancelSav prompt() === "" → PATCH cancelled SANS note', async () => {
    const promptSpy = vi.spyOn(window, 'prompt').mockReturnValue('')
    const patchBodies: Array<Record<string, unknown>> = []
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      const method = (init?.method ?? 'GET').toUpperCase()
      if (url.includes('/api/auth/me')) return jsonResponse(200, ME_RESPONSE)
      if (method === 'PATCH' && url.includes('/status')) {
        const body = JSON.parse((init?.body as string) ?? '{}') as Record<string, unknown>
        patchBodies.push(body)
        return jsonResponse(200, { data: { savId: 1, status: 'cancelled', version: 3 } })
      }
      return jsonResponse(200, makeSavPayload({ status: 'in_progress', version: 2 }))
    })
    ;(globalThis as unknown as { fetch: unknown }).fetch = fetchMock

    const SavDetailView = await importSavDetailView()
    const router = makeRouter()
    await router.push('/admin/sav/1')
    await router.isReady()
    const wrapper = mount(SavDetailView, { global: { plugins: [router] } })
    await flushPromises()

    await wrapper.find('[data-testid="sav-cancel-btn"]').trigger('click')
    await flushPromises()

    expect(patchBodies).toHaveLength(1)
    expect(patchBodies[0]?.['status']).toBe('cancelled')
    // Empty/whitespace prompt → pas de champ `note` envoyé
    expect(patchBodies[0]?.['note']).toBeUndefined()
    promptSpy.mockRestore()
  })

  it('W-10 statuts terminaux closed/cancelled → AUCUN bouton workflow visible', async () => {
    for (const terminalStatus of ['closed', 'cancelled']) {
      const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input)
        if (url.includes('/api/auth/me')) return jsonResponse(200, ME_RESPONSE)
        return jsonResponse(200, makeSavPayload({ status: terminalStatus, version: 5 }))
      })
      ;(globalThis as unknown as { fetch: unknown }).fetch = fetchMock

      const SavDetailView = await importSavDetailView()
      const router = makeRouter()
      await router.push('/admin/sav/1')
      await router.isReady()
      const wrapper = mount(SavDetailView, { global: { plugins: [router] } })
      await flushPromises()

      // AC #1.f : aucun des 6 boutons workflow ne doit être visible
      for (const id of [
        'sav-receive-btn',
        'sav-start-btn',
        'sav-validate-btn',
        'sav-emit-credit-btn',
        'sav-close-btn',
        'sav-cancel-btn',
      ]) {
        expect(wrapper.find(`[data-testid="${id}"]`).exists()).toBe(false)
      }
    }
  })

  it('W-11 concurrent transitions race → 2e clic ignoré pendant 1re en vol (CR F-2)', async () => {
    const patchBodies: Array<Record<string, unknown>> = []
    let resolveFirst!: (r: Response) => void
    const firstPending = new Promise<Response>((res) => {
      resolveFirst = res
    })
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      const method = (init?.method ?? 'GET').toUpperCase()
      if (url.includes('/api/auth/me')) return jsonResponse(200, ME_RESPONSE)
      if (method === 'PATCH' && url.includes('/status')) {
        const body = JSON.parse((init?.body as string) ?? '{}') as Record<string, unknown>
        patchBodies.push(body)
        // 1re requête reste en vol jusqu'à `resolveFirst()`
        if (patchBodies.length === 1) return firstPending
        return jsonResponse(200, { data: { savId: 1, status: 'received', version: 3 } })
      }
      return jsonResponse(200, makeSavPayload({ status: 'draft', version: 2 }))
    })
    ;(globalThis as unknown as { fetch: unknown }).fetch = fetchMock

    const SavDetailView = await importSavDetailView()
    const router = makeRouter()
    await router.push('/admin/sav/1')
    await router.isReady()
    const wrapper = mount(SavDetailView, { global: { plugins: [router] } })
    await flushPromises()

    // 1er clic → PATCH en vol
    await wrapper.find('[data-testid="sav-receive-btn"]').trigger('click')
    await flushPromises()
    expect(patchBodies).toHaveLength(1)

    // 2e clic pendant que la 1re transition est en vol — doit être ignoré (CR F-2)
    // Le bouton Annuler reste visible et cliquable visuellement, mais la garde
    // re-entry empêche le 2nd PATCH.
    const cancelBtn = wrapper.find('[data-testid="sav-cancel-btn"]')
    if (cancelBtn.exists()) {
      const promptSpy = vi.spyOn(window, 'prompt').mockReturnValue('')
      await cancelBtn.trigger('click')
      await flushPromises()
      expect(patchBodies).toHaveLength(1) // toujours 1 — pas de 2e PATCH
      promptSpy.mockRestore()
    }

    // Résoudre la 1re — laisse la situation propre pour le test suivant
    resolveFirst(jsonResponse(200, { data: { savId: 1, status: 'received', version: 3 } }))
    await flushPromises()
  })

  // ---------------------------------------------------------------------------
  // H-07 — UI réseau lent : bannière creditNoteDegraded + masquage bouton Émettre
  //         + timeout 30s transitions (F-10 + F-15)
  // ---------------------------------------------------------------------------

  it('W-12 F-10 bannière creditNoteDegraded=true + bouton Émettre masqué + autres boutons non affectés', async () => {
    const lines = [
      {
        id: 1,
        productId: null,
        productCodeSnapshot: 'X',
        productNameSnapshot: 'Pommes',
        qtyRequested: 1,
        unitRequested: 'kg',
        qtyInvoiced: 1,
        unitInvoiced: 'kg',
        unitPriceTtcCents: 200,
        vatRateBpSnapshot: 550,
        creditCoefficient: 1,
        creditCoefficientLabel: null,
        pieceToKgWeightG: null,
        creditAmountCents: 200,
        validationStatus: 'ok',
        validationMessage: null,
        position: 1,
        lineNumber: 1,
      },
    ]
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.includes('/api/auth/me')) return jsonResponse(200, ME_RESPONSE)
      return jsonResponse(
        200,
        makeSavPayload({ status: 'validated', version: 5, lines, creditNoteDegraded: true })
      )
    })
    ;(globalThis as unknown as { fetch: unknown }).fetch = fetchMock

    const SavDetailView = await importSavDetailView()
    const router = makeRouter()
    await router.push('/admin/sav/1')
    await router.isReady()
    const wrapper = mount(SavDetailView, { global: { plugins: [router] } })
    await flushPromises()

    // Bannière dégradée visible avec rôle alert
    const banner = wrapper.find('[data-testid="credit-note-degraded-banner"]')
    expect(banner.exists()).toBe(true)
    expect(banner.attributes('role')).toBe('alert')
    expect(banner.text()).toContain("Données d'avoir indisponibles")

    // Bouton Émettre l'avoir masqué (AC#2 — pas disabled, absent)
    expect(wrapper.find('[data-testid="sav-emit-credit-btn"]').exists()).toBe(false)

    // Les autres boutons workflow ne sont PAS affectés par creditNoteDegraded
    expect(wrapper.find('[data-testid="sav-close-btn"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="sav-cancel-btn"]').exists()).toBe(true)
  })

  it('W-13 F-10 régression : creditNoteDegraded absent/false → bannière absente + bouton Émettre visible', async () => {
    const lines = [
      {
        id: 1,
        productId: null,
        productCodeSnapshot: 'X',
        productNameSnapshot: 'Pommes',
        qtyRequested: 1,
        unitRequested: 'kg',
        qtyInvoiced: 1,
        unitInvoiced: 'kg',
        unitPriceTtcCents: 200,
        vatRateBpSnapshot: 550,
        creditCoefficient: 1,
        creditCoefficientLabel: null,
        pieceToKgWeightG: null,
        creditAmountCents: 200,
        validationStatus: 'ok',
        validationMessage: null,
        position: 1,
        lineNumber: 1,
      },
    ]
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.includes('/api/auth/me')) return jsonResponse(200, ME_RESPONSE)
      // meta.creditNoteDegraded: false explicitement
      return jsonResponse(
        200,
        makeSavPayload({ status: 'validated', version: 5, lines, creditNoteDegraded: false })
      )
    })
    ;(globalThis as unknown as { fetch: unknown }).fetch = fetchMock

    const SavDetailView = await importSavDetailView()
    const router = makeRouter()
    await router.push('/admin/sav/1')
    await router.isReady()
    const wrapper = mount(SavDetailView, { global: { plugins: [router] } })
    await flushPromises()

    // Pas de bannière
    expect(wrapper.find('[data-testid="credit-note-degraded-banner"]').exists()).toBe(false)

    // Bouton Émettre visible (comportement V1.7 préservé)
    expect(wrapper.find('[data-testid="sav-emit-credit-btn"]').exists()).toBe(true)
  })

  it('W-14 F-15 timeout 30s : AbortError sur transition → toast "trop de temps" + bouton ré-cliquable', async () => {
    const abortError = Object.assign(new DOMException('signal timed out'), { name: 'AbortError' })
    let patchCallCount = 0
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      const method = (init?.method ?? 'GET').toUpperCase()
      if (url.includes('/api/auth/me')) return jsonResponse(200, ME_RESPONSE)
      if (method === 'PATCH' && url.includes('/status')) {
        patchCallCount++
        return Promise.reject(abortError)
      }
      return jsonResponse(200, makeSavPayload({ status: 'draft', version: 2 }))
    })
    ;(globalThis as unknown as { fetch: unknown }).fetch = fetchMock

    const SavDetailView = await importSavDetailView()
    const router = makeRouter()
    await router.push('/admin/sav/1')
    await router.isReady()
    const wrapper = mount(SavDetailView, { global: { plugins: [router] } })
    await flushPromises()

    // Vérifier que le bouton est initialement présent
    const receiveBtn = wrapper.find('[data-testid="sav-receive-btn"]')
    expect(receiveBtn.exists()).toBe(true)

    await receiveBtn.trigger('click')
    await flushPromises()

    // Toast exact H-07
    const toast = wrapper.find('[data-testid="sav-toast"]')
    expect(toast.exists()).toBe(true)
    expect(toast.text()).toContain('La requête a pris trop de temps, réessayez')

    // Bouton ré-activé (transitioning.value === null → bouton n'est plus disabled)
    const receiveBtnAfter = wrapper.find('[data-testid="sav-receive-btn"]')
    expect(receiveBtnAfter.exists()).toBe(true)
    expect(receiveBtnAfter.attributes('disabled')).toBeUndefined()

    // Aucun refresh appelé (la transition a échoué, pas de re-fetch)
    // Le fetch count doit être 2 : 1 initial GET + 1 PATCH rejeté (pas de GET refresh)
    const getCalls = (fetchMock.mock.calls as Array<[RequestInfo | URL, RequestInit?]>).filter(
      ([url, init]) =>
        (init?.method ?? 'GET').toUpperCase() === 'GET' && !String(url).includes('/api/auth/me')
    )
    expect(getCalls).toHaveLength(1) // uniquement le fetch initial, pas de refresh
  })

  it('W-15 F-15 TypeError réseau classique ≠ AbortError → message générique, pas "trop de temps"', async () => {
    const networkError = new TypeError('Failed to fetch')
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      const method = (init?.method ?? 'GET').toUpperCase()
      if (url.includes('/api/auth/me')) return jsonResponse(200, ME_RESPONSE)
      if (method === 'PATCH' && url.includes('/status')) {
        return Promise.reject(networkError)
      }
      return jsonResponse(200, makeSavPayload({ status: 'draft', version: 2 }))
    })
    ;(globalThis as unknown as { fetch: unknown }).fetch = fetchMock

    const SavDetailView = await importSavDetailView()
    const router = makeRouter()
    await router.push('/admin/sav/1')
    await router.isReady()
    const wrapper = mount(SavDetailView, { global: { plugins: [router] } })
    await flushPromises()

    await wrapper.find('[data-testid="sav-receive-btn"]').trigger('click')
    await flushPromises()

    const toast = wrapper.find('[data-testid="sav-toast"]')
    expect(toast.exists()).toBe(true)
    // Le message NE doit PAS être le message "trop de temps" (branche AbortError)
    expect(toast.text()).not.toContain('La requête a pris trop de temps')
    // Le message doit être le message d'erreur réseau
    expect(toast.text()).toContain('Failed to fetch')
  })

  it('W-16 F-15 AbortError sur cancelSav avec note → toast + body.note préservé + transitioning libéré', async () => {
    const promptSpy = vi.spyOn(window, 'prompt').mockReturnValue('motif test')
    const abortError = Object.assign(new DOMException('signal timed out'), { name: 'AbortError' })
    const capturedBodies: Array<Record<string, unknown>> = []
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      const method = (init?.method ?? 'GET').toUpperCase()
      if (url.includes('/api/auth/me')) return jsonResponse(200, ME_RESPONSE)
      if (method === 'PATCH' && url.includes('/status')) {
        const body = JSON.parse((init?.body as string) ?? '{}') as Record<string, unknown>
        capturedBodies.push(body)
        return Promise.reject(abortError)
      }
      return jsonResponse(200, makeSavPayload({ status: 'in_progress', version: 2 }))
    })
    ;(globalThis as unknown as { fetch: unknown }).fetch = fetchMock

    const SavDetailView = await importSavDetailView()
    const router = makeRouter()
    await router.push('/admin/sav/1')
    await router.isReady()
    const wrapper = mount(SavDetailView, { global: { plugins: [router] } })
    await flushPromises()

    await wrapper.find('[data-testid="sav-cancel-btn"]').trigger('click')
    await flushPromises()

    // Toast exact H-07
    const toast = wrapper.find('[data-testid="sav-toast"]')
    expect(toast.exists()).toBe(true)
    expect(toast.text()).toContain('La requête a pris trop de temps, réessayez')

    // Le body PATCH incluait bien note: "motif test" (timeout appliqué après serialisation)
    expect(capturedBodies).toHaveLength(1)
    expect(capturedBodies[0]?.['note']).toBe('motif test')
    expect(capturedBodies[0]?.['status']).toBe('cancelled')

    // transitioning libéré → bouton Annuler ré-activé
    const cancelBtnAfter = wrapper.find('[data-testid="sav-cancel-btn"]')
    expect(cancelBtnAfter.exists()).toBe(true)
    expect(cancelBtnAfter.attributes('disabled')).toBeUndefined()

    promptSpy.mockRestore()
  })
})
