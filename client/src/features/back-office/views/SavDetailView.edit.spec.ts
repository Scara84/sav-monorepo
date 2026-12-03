import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import { createRouter, createWebHistory } from 'vue-router'
import SavDetailView from './SavDetailView.vue'

/**
 * Story 3.6b — tests composant édition inline lignes + bouton Valider.
 *
 * 8 scénarios TC-01..08 de l'AC #11.
 */

function makeRouter() {
  return createRouter({
    history: createWebHistory(),
    routes: [
      { path: '/admin/sav', name: 'admin-sav-list', component: { template: '<div/>' } },
      { path: '/admin/sav/:id', name: 'admin-sav-detail', component: SavDetailView },
    ],
  })
}

interface FetchCall {
  url: string
  method: string
  body: unknown
}

function makeFetchController(detailPayload: unknown) {
  const calls: FetchCall[] = []
  const responsesByPattern: Array<{
    match: (url: string, method: string) => boolean
    response: { status: number; body: unknown }
  }> = []

  const fn = vi.fn((url: string, init?: RequestInit) => {
    const method = (init?.method ?? 'GET').toUpperCase()
    let body: unknown = null
    if (init?.body && typeof init.body === 'string') {
      try {
        body = JSON.parse(init.body)
      } catch {
        body = init.body
      }
    }
    calls.push({ url, method, body })

    const match = responsesByPattern.find((r) => r.match(url, method))
    if (match) {
      return Promise.resolve({
        status: match.response.status,
        ok: match.response.status >= 200 && match.response.status < 300,
        json: () => Promise.resolve(match.response.body),
      } as unknown as Response)
    }
    if (url === '/api/auth/me') {
      return Promise.resolve(new Response(JSON.stringify({ user: { sub: 42, type: 'operator' } })))
    }
    // default : GET detail
    if (method === 'GET') {
      return Promise.resolve({
        status: 200,
        ok: true,
        json: () => Promise.resolve(detailPayload),
      } as unknown as Response)
    }
    return Promise.resolve({
      status: 500,
      ok: false,
      json: () => Promise.resolve({ error: { message: 'unexpected' } }),
    } as unknown as Response)
  })
  ;(globalThis as unknown as { fetch: unknown }).fetch = fn

  return {
    calls,
    fn,
    onceFor(
      match: (url: string, method: string) => boolean,
      response: { status: number; body: unknown }
    ) {
      responsesByPattern.push({ match, response })
    },
  }
}

async function mountDetail() {
  const router = makeRouter()
  await router.push('/admin/sav/1')
  await router.isReady()
  return mount(SavDetailView, { global: { plugins: [router] } })
}

const SETTINGS_SNAPSHOT = {
  vat_rate_default_bp: 550,
  group_manager_discount_bp: 400,
}

type LineOverride = {
  id?: number
  lineNumber?: number | null
  position?: number
  productCodeSnapshot?: string
  productNameSnapshot?: string
  qtyRequested?: number
  unitRequested?: string
  qtyArbitrated?: number | null
  unitArbitrated?: string | null
  qtyInvoiced?: number | null
  unitInvoiced?: string | null
  unitPriceTtcCents?: number | null
  vatRateBpSnapshot?: number | null
  creditCoefficient?: number
  creditCoefficientLabel?: string | null
  pieceToKgWeightG?: number | null
  creditAmountCents?: number | null
  validationStatus?: string
  validationMessage?: string | null
}

function line(overrides: LineOverride = {}) {
  return {
    id: 100,
    productId: null,
    lineNumber: 1,
    position: 1,
    productCodeSnapshot: 'POM-01',
    productNameSnapshot: 'Pommes',
    qtyRequested: 10,
    unitRequested: 'kg',
    qtyArbitrated: null,
    unitArbitrated: null,
    unitPriceTtcArbitratedCents: null,
    qtyInvoiced: 10,
    unitInvoiced: 'kg',
    unitPriceTtcCents: 250,
    vatRateBpSnapshot: 550,
    creditCoefficient: 1,
    creditCoefficientLabel: null,
    pieceToKgWeightG: null,
    creditAmountCents: 2500,
    validationStatus: 'ok',
    validationMessage: null,
    ...overrides,
  }
}

function buildPayload(overrides: { status?: string; version?: number; lines?: LineOverride[] }) {
  return {
    data: {
      sav: {
        id: 1,
        reference: 'SAV-2026-00001',
        status: overrides.status ?? 'in_progress',
        version: overrides.version ?? 1,
        groupId: null,
        invoiceRef: 'FAC-1',
        invoiceFdpCents: 0,
        totalAmountCents: 0,
        tags: [],
        assignedTo: null,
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
        assignee: null,
        lines: (overrides.lines ?? [line()]).map((l) => line(l)),
        files: [],
      },
      comments: [],
      auditTrail: [],
      settingsSnapshot: SETTINGS_SNAPSHOT,
    },
  }
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('SavDetailView — édition inline lignes (Story 3.6b)', () => {
  beforeEach(() => {
    // Évite que window.confirm bloque les tests.
    vi.stubGlobal('confirm', () => true)
  })

  it('TC-01 : clic Éditer ligne → inputs visibles (qty, unit, prix, coef)', async () => {
    makeFetchController(buildPayload({ lines: [line({ id: 100 })] }))
    const w = await mountDetail()
    await flushPromises()

    expect(w.find('[data-testid="edit-line-100"]').exists()).toBe(true)
    await w.find('[data-testid="edit-line-100"]').trigger('click')

    expect(w.find('[data-testid="edit-qty-requested-100"]').exists()).toBe(true)
    expect(w.find('[data-testid="save-line-100"]').exists()).toBe(true)
  })

  it('complète uniquement la TVA manquante de la facture boutique', async () => {
    const payload = buildPayload({ lines: [line({ vatRateBpSnapshot: null })] })
    const ctrl = makeFetchController({
      ...payload, data: { ...payload.data, sav: { ...payload.data.sav, invoiceSource: 'prestashop' } },
    })
    const w = await mountDetail()
    await flushPromises()
    await w.get('#edit-line-100').trigger('click')
    const rate = w.get('#edit-invoice-vat-100')
    await rate.setValue('5,501')
    await w.get('[data-testid="save-line-100"]').trigger('click')
    expect(ctrl.calls.some(call => call.method === 'PATCH')).toBe(false)
    await rate.setValue('5,5')
    await w.get('[data-testid="save-line-100"]').trigger('click')
    expect(ctrl.calls.find(call => call.method === 'PATCH')?.body).toEqual({ vatRateBpSnapshot: 550, version: 1 })
  })

  it('TC-02 : Enter sur input → PATCH déclenché avec patch diff', async () => {
    const ctrl = makeFetchController(buildPayload({ lines: [line({ id: 100, qtyRequested: 10 })] }))
    ctrl.onceFor((url, m) => m === 'PATCH' && url.includes('/api/sav/1/lines/100'), {
      status: 200,
      body: { data: { savId: 1, lineId: 100, version: 2, validationStatus: 'ok' } },
    })
    const w = await mountDetail()
    await flushPromises()

    await w.find('[data-testid="edit-line-100"]').trigger('click')
    const input = w.find('[data-testid="edit-qty-requested-100"]')
    await input.setValue('12')
    await input.trigger('keydown', { key: 'Enter' })
    await flushPromises()

    const patchCall = ctrl.calls.find((c) => c.method === 'PATCH')
    expect(patchCall).toBeTruthy()
    expect(patchCall?.body).toEqual({
      qtyRequested: 12,
      version: 1,
    })
  })

  it('enregistre le prix de facture lorsque l’opérateur le ressaisit explicitement', async () => {
    const ctrl = makeFetchController(buildPayload({}))
    const w = await mountDetail()
    await flushPromises()
    await w.get('#edit-line-100').trigger('click')
    const price = w.get('[data-testid="edit-unit-price-arbitrated-100"]')
    await price.setValue('')
    await price.setValue('2.50')
    await w.get('[data-testid="save-line-100"]').trigger('click')
    expect(ctrl.calls.find(call => call.method === 'PATCH')?.body).toEqual({
      unitPriceTtcArbitratedCents: 250, version: 1,
    })
  })

  it('utilise l’unité facturée pour un premier arbitrage', async () => {
    const ctrl = makeFetchController(buildPayload({ lines: [line({ unitInvoiced: 'liter' })] }))
    const w = await mountDetail()
    await flushPromises()
    await w.get('#edit-line-100').trigger('click')
    expect(w.get<HTMLSelectElement>('#edit-unit-arbitrated-100').element.value).toBe('liter')
    await w.get('#edit-qty-arbitrated-100').setValue('2')
    await w.get('[data-testid="save-line-100"]').trigger('click')
    expect(ctrl.calls.find(call => call.method === 'PATCH')?.body).toEqual({
      qtyArbitrated: 2, unitArbitrated: 'liter', version: 1,
    })
  })

  it('demande une unité manquante avant d’enregistrer l’arbitrage', async () => {
    const ctrl = makeFetchController(buildPayload({ lines: [line({ unitInvoiced: null })] }))
    const w = await mountDetail()
    await flushPromises()
    await w.get('#edit-line-100').trigger('click')
    await w.get('#edit-qty-arbitrated-100').setValue('2')
    await w.get('[data-testid="save-line-100"]').trigger('click')
    expect(w.get('#sav-line-100 [role="alert"]').text()).toContain('Choisissez une unité')
    expect(ctrl.calls.some(call => call.method === 'PATCH')).toBe(false)
    await w.get('#edit-unit-arbitrated-100').setValue('piece')
    await w.get('[data-testid="save-line-100"]').trigger('click')
    expect(ctrl.calls.find(call => call.method === 'PATCH')?.body).toEqual({
      qtyArbitrated: 2, unitArbitrated: 'piece', version: 1,
    })
  })

  it('TC-03 : Esc sur input → annule, aucun PATCH émis', async () => {
    const ctrl = makeFetchController(buildPayload({ lines: [line({ id: 100 })] }))
    const w = await mountDetail()
    await flushPromises()

    await w.find('[data-testid="edit-line-100"]').trigger('click')
    const input = w.find('[data-testid="edit-qty-requested-100"]')
    await input.setValue('999')
    await input.trigger('keydown', { key: 'Escape' })
    await flushPromises()

    // Retour au mode lecture : pas d'input visible
    expect(w.find('[data-testid="edit-qty-requested-100"]').exists()).toBe(false)
    const patchCall = ctrl.calls.find((c) => c.method === 'PATCH')
    expect(patchCall).toBeFalsy()
  })

  it('signale une unité facturée absente même si la demande précise une unité', async () => {
    makeFetchController(buildPayload({ lines: [line({ qtyInvoiced: 6, unitInvoiced: null, unitRequested: 'piece' })] }))
    const w = await mountDetail()
    await flushPromises()
    expect(w.get('.sav-line-invoiced').text()).toMatch(/Facturé\s*6 · unité à préciser/)
  })

  it('relit les quantités et l’avoir TTC après correction sur deux taux de TVA', async () => {
    const first = line({
      productNameSnapshot: 'Carottes', qtyRequested: 4, unitRequested: 'piece', qtyInvoiced: 6,
      qtyArbitrated: 2, unitArbitrated: null, unitPriceTtcCents: 1055, creditAmountCents: 2000,
    })
    const second = line({ id: 101, qtyArbitrated: 1, unitArbitrated: 'kg', unitPriceTtcCents: 1200, vatRateBpSnapshot: 2000, creditAmountCents: 1000 })
    const ctrl = makeFetchController(buildPayload({ lines: [first, second] }))
    const w = await mountDetail()
    await flushPromises()
    expect(w.get('[data-testid="sav-line-100-arbitration-row"]').text()).toContain('2 kg')
    expect(w.get('.sav-line-request').text()).toMatch(/Demandé\s*4 pièces/)
    expect(w.get('.sav-line-invoiced').text()).toMatch(/Facturé\s*6 kg/)
    expect(w.get('.line-credit').text()).toMatch(/21,10\s*€/)
    expect(w.get('[data-testid="preview-ttc"]').text()).toMatch(/33,10\s*€/)

    await w.get('#edit-line-100').trigger('click')
    expect(w.get<HTMLInputElement>('#edit-qty-requested-100').element.value).toBe('4')
    expect(w.get<HTMLSelectElement>('[data-testid="edit-unit-requested-100"]').element.value).toBe('piece')
    expect(w.get<HTMLInputElement>('#edit-qty-arbitrated-100').element.value).toBe('2')
    expect(w.get<HTMLSelectElement>('[data-testid="edit-unit-arbitrated-100"]').element.value).toBe('kg')

    ctrl.onceFor((url, m) => m === 'PATCH' && url.endsWith('/lines/100'), {
      status: 200, body: { data: { version: 2 } },
    })
    ctrl.onceFor((url, m) => m === 'GET' && url === '/api/sav/1', {
      status: 200, body: buildPayload({ version: 2, lines: [{ ...first, qtyArbitrated: 3, creditAmountCents: 3000 }, second] }),
    })
    await w.get('#edit-qty-arbitrated-100').setValue('3')
    expect(w.get('.line-credit').text()).toMatch(/Avoir TTC enregistré\s*21,10\s*€/)
    await w.get('[data-testid="save-line-100"]').trigger('click')
    await flushPromises()
    expect(ctrl.calls.find(c => c.method === 'PATCH')?.body).toEqual({ qtyArbitrated: 3, unitArbitrated: 'kg', version: 1 })
    expect(w.get('[data-testid="sav-line-100-request-row"]').text()).toContain('4 pièces')
    expect(w.get('[data-testid="sav-line-100-arbitration-row"]').text()).toContain('3 kg')
    expect(w.get('[data-testid="sav-line-100-arbitration-row"]').text()).toMatch(/31,65\s*€/)
    expect(w.get('[data-testid="preview-ht"]').text()).toMatch(/40,00\s*€/)
    expect(w.get('[data-testid="preview-vat"]').text()).toMatch(/3,65\s*€/)
    expect(w.get('[data-testid="preview-ttc"]').text()).toMatch(/43,65\s*€/)

    await w.get('#edit-line-100').trigger('click')
    expect(w.get<HTMLInputElement>('#edit-qty-requested-100').element.value).toBe('4')
    expect(w.get<HTMLInputElement>('#edit-qty-arbitrated-100').element.value).toBe('3')
    expect(w.get('.sav-line-invoiced').text()).toMatch(/Facturé\s*6 kg/)
    await w.get('#edit-qty-arbitrated-100').setValue('9')
    await w.get('#edit-qty-arbitrated-100').trigger('keydown', { key: 'Escape' })
    expect(w.get('[data-testid="sav-line-100-arbitration-row"]').text()).toContain('3 kg')
    expect(w.get('[data-testid="preview-ttc"]').text()).toMatch(/43,65\s*€/)
    expect(ctrl.calls.filter(c => c.method === 'PATCH')).toHaveLength(1)
  })

  it.each([
    ['requested', ''], ['requested', '0'], ['requested', '0.0001'],
    ['arbitrated', '-1'], ['arbitrated', '100000'],
  ])('explique la quantité %s invalide (%s) sans enregistrer', async (field, value) => {
    const ctrl = makeFetchController(buildPayload({}))
    const w = await mountDetail()
    await flushPromises()
    await w.get('#edit-line-100').trigger('click')
    const input = w.get(`#edit-qty-${field}-100`)
    await input.setValue(value)
    await w.get('[data-testid="save-line-100"]').trigger('click')
    expect(w.get('#sav-line-100 [role="alert"]').text()).toContain('Saisissez une quantité')
    expect(input.attributes('aria-invalid')).toBe('true')
    expect(ctrl.calls.some(c => c.method === 'PATCH')).toBe(false)
  })

  it('conserve le brouillon après un refus et restaure la ligne lors de l’annulation', async () => {
    const ctrl = makeFetchController(buildPayload({}))
    ctrl.onceFor((_url, m) => m === 'PATCH', { status: 403, body: { error: { message: 'Modification interdite.' } } })
    const w = await mountDetail()
    await flushPromises()
    await w.get('#edit-line-100').trigger('click')
    await w.get('#edit-qty-requested-100').setValue('11')
    await w.get('[data-testid="save-line-100"]').trigger('click')
    await flushPromises()
    expect(w.get('#sav-line-100 [role="alert"]').text()).toBe('Modification interdite.')
    expect(w.get<HTMLInputElement>('#edit-qty-requested-100').element.value).toBe('11')
    await w.get('#edit-qty-requested-100').trigger('keydown', { key: 'Escape' })
    expect(w.get('[data-testid="sav-line-100-request-row"]').text()).toContain('10 kg')
    expect(w.find('#line-error-100').exists()).toBe(false)
  })

  it('verrouille les contrôles de la ligne validée', async () => {
    const ctrl = makeFetchController(buildPayload({ status: 'validated' }))
    const w = await mountDetail()
    await flushPromises()
    for (const action of ['edit', 'delete']) {
      const button = w.get(`[data-testid="${action}-line-100"]`)
      expect(button.attributes('disabled')).toBeDefined()
      await button.trigger('click')
    }
    expect(w.find('#edit-qty-requested-100').exists()).toBe(false)
    expect(ctrl.calls.every(call => call.method === 'GET')).toBe(true)
  })

  it('TC-04 : ligne to_calculate en édition → champ « Poids unité (g) » visible', async () => {
    makeFetchController(
      buildPayload({
        lines: [
          line({
            id: 100,
            validationStatus: 'to_calculate',
            unitRequested: 'kg',
            unitInvoiced: 'piece',
            pieceToKgWeightG: null,
          }),
        ],
      })
    )
    const w = await mountDetail()
    await flushPromises()

    await w.find('[data-testid="edit-line-100"]').trigger('click')
    expect(w.find('[data-testid="edit-piece-to-kg-weight-g"]').exists()).toBe(true)
  })

  it('TC-05 : ligne qty_exceeds_invoice → badge avec title=validationMessage', async () => {
    makeFetchController(
      buildPayload({
        lines: [
          line({
            id: 100,
            validationStatus: 'qty_exceeds_invoice',
            validationMessage: 'Quantité demandée (10) > quantité facturée (5)',
          }),
        ],
      })
    )
    const w = await mountDetail()
    await flushPromises()

    const badge = w.find('.validation-badge')
    expect(badge.exists()).toBe(true)
    expect(badge.attributes('title')).toBe('Quantité demandée (10) > quantité facturée (5)')
    expect(badge.text()).toBe('qty_exceeds_invoice')
  })

  it('TC-06 : bouton Valider disabled si 1+ ligne non-ok', async () => {
    makeFetchController(
      buildPayload({
        lines: [line({ id: 100 }), line({ id: 101, validationStatus: 'unit_mismatch' })],
      })
    )
    const w = await mountDetail()
    await flushPromises()

    const btn = w.find('[data-testid="sav-validate-btn"]')
    expect(btn.exists()).toBe(true)
    expect(btn.attributes('disabled')).toBeDefined()
  })

  it('TC-07 : bouton Valider enabled si toutes lignes ok + status in_progress → clic → PATCH /status', async () => {
    // V1.13 AC#8 — le gate exige aussi creditNote.pdfWebUrl présent.
    const payload = buildPayload({ lines: [line({ id: 100 }), line({ id: 101 })] }) as {
      data: { creditNote?: unknown }
    }
    payload.data.creditNote = {
      id: 9,
      number: 1,
      numberFormatted: 'AV-2026-00001',
      bonType: 'AVOIR',
      totalTtcCents: 0,
      pdfWebUrl: 'https://onedrive.example/AV-2026-00001.pdf',
      issuedAt: '2026-03-02T10:00:00.000Z',
      issuedByOperatorId: 42,
    }
    const ctrl = makeFetchController(payload)
    ctrl.onceFor((url, m) => m === 'PATCH' && url.includes('/api/sav/1/status'), {
      status: 200,
      body: { data: { savId: 1, status: 'validated', version: 2 } },
    })

    const w = await mountDetail()
    await flushPromises()

    const btn = w.find('[data-testid="sav-validate-btn"]')
    expect(btn.attributes('disabled')).toBeUndefined()
    await btn.trigger('click')
    await flushPromises()

    const patchStatusCall = ctrl.calls.find(
      (c) => c.method === 'PATCH' && c.url.includes('/api/sav/1/status')
    )
    expect(patchStatusCall).toBeTruthy()
    expect(patchStatusCall?.body).toMatchObject({ status: 'validated', version: 1 })
  })

  it("TC-07b : validation OK + wallet warning → toast opérateur explicite", async () => {
    const payload = buildPayload({ lines: [line({ id: 100 }), line({ id: 101 })] }) as {
      data: { creditNote?: unknown }
    }
    payload.data.creditNote = {
      id: 9,
      number: 1,
      numberFormatted: 'AV-2026-00001',
      bonType: 'AVOIR',
      totalTtcCents: 0,
      pdfWebUrl: 'https://onedrive.example/AV-2026-00001.pdf',
      issuedAt: '2026-03-02T10:00:00.000Z',
      issuedByOperatorId: 42,
    }
    const ctrl = makeFetchController(payload)
    ctrl.onceFor((url, m) => m === 'PATCH' && url.includes('/api/sav/1/status'), {
      status: 200,
      body: {
        data: {
          savId: 1,
          status: 'validated',
          version: 2,
          walletWarnings: [
            {
              code: 'WALLET_HTTP_FAILED',
              message:
                "SAV validé, mais le crédit wallet a échoué: API wallet en erreur (HTTP 502).",
            },
          ],
        },
      },
    })

    const w = await mountDetail()
    await flushPromises()

    await w.find('[data-testid="sav-validate-btn"]').trigger('click')
    await flushPromises()

    const toast = w.find('[data-testid="sav-toast"]')
    expect(toast.exists()).toBe(true)
    expect(toast.text()).toContain('crédit wallet a échoué')
  })

  it('TC-08 : 409 VERSION_CONFLICT au save ligne → toast + refresh auto', async () => {
    const ctrl = makeFetchController(buildPayload({ lines: [line({ id: 100 })] }))
    ctrl.onceFor((url, m) => m === 'PATCH' && url.includes('/api/sav/1/lines/100'), {
      status: 409,
      body: {
        error: {
          code: 'CONFLICT',
          message: 'Version périmée',
          details: { code: 'VERSION_CONFLICT', currentVersion: 5 },
        },
      },
    })

    const w = await mountDetail()
    await flushPromises()

    await w.find('[data-testid="edit-line-100"]').trigger('click')
    const input = w.find('[data-testid="edit-qty-requested-100"]')
    await input.setValue('15')
    await input.trigger('keydown', { key: 'Enter' })
    await flushPromises()

    const toast = w.find('[data-testid="sav-toast"]')
    expect(toast.exists()).toBe(true)
    expect(toast.text()).toContain('Rechargez')

    // Refresh auto : au moins un 2e GET /api/sav/1
    const detailGets = ctrl.calls.filter((c) => c.method === 'GET' && c.url.includes('/api/sav/1'))
    expect(detailGets.length).toBeGreaterThanOrEqual(2)
  })

  it('TC-09 : clic Supprimer → DELETE appelé + refresh', async () => {
    const ctrl = makeFetchController(buildPayload({ lines: [line({ id: 100 })] }))
    ctrl.onceFor((url, m) => m === 'DELETE' && url.includes('/api/sav/1/lines/100'), {
      status: 200,
      body: { data: { savId: 1, version: 2 } },
    })

    const w = await mountDetail()
    await flushPromises()

    await w.find('[data-testid="delete-line-100"]').trigger('click')
    await flushPromises()

    const deleteCall = ctrl.calls.find(
      (c) => c.method === 'DELETE' && c.url.includes('/api/sav/1/lines/100')
    )
    expect(deleteCall).toBeTruthy()
    expect(deleteCall?.body).toMatchObject({ version: 1 })
  })

  it('TC-10 : bouton Ajouter ligne → modal ouvert + submit → POST', async () => {
    const ctrl = makeFetchController(buildPayload({ lines: [line({ id: 100 })] }))
    ctrl.onceFor((url, m) => m === 'POST' && url.includes('/api/sav/1/lines'), {
      status: 201,
      body: { data: { savId: 1, lineId: 200, version: 2, validationStatus: 'ok' } },
    })

    const w = await mountDetail()
    await flushPromises()

    await w.find('[data-testid="sav-add-line-btn"]').trigger('click')
    await flushPromises()

    expect(w.find('[data-testid="add-line-dialog"]').exists()).toBe(true)

    // Remplir et soumettre (trigger sur le form, pas sur le bouton — jsdom-safe)
    await w.find('#add-line-code').setValue('P-NEW')
    await w.find('#add-line-name').setValue('Nouveau produit')
    await w.find('#add-line-qty').setValue('3')
    await w.find('[data-testid="add-line-dialog"] form').trigger('submit.prevent')
    await flushPromises()

    const postCall = ctrl.calls.find(
      (c) => c.method === 'POST' && c.url.includes('/api/sav/1/lines')
    )
    expect(postCall).toBeTruthy()
    expect(postCall?.body).toMatchObject({
      productCodeSnapshot: 'P-NEW',
      productNameSnapshot: 'Nouveau produit',
      qtyRequested: 3,
      unitRequested: 'kg',
      version: 1,
    })
  })
})
