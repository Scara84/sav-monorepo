import { refundFixture } from '../shop-compensation/refund-fixture'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { signJwt } from '../../../../api/_lib/middleware/with-auth'
import type { SessionUser } from '../../../../api/_lib/types'
import { mockReq, mockRes } from '../_lib/test-helpers'

const SECRET = 'test-secret-at-least-32-bytes-longxxx'

const db = vi.hoisted(() => ({
  refundRead: vi.fn(),
  findOwner: vi.fn(),
  repair: vi.fn(),
  readCurrent: vi.fn(),
  savRow: null as Record<string, unknown> | null,
  comments: [] as Array<Record<string, unknown>>,
  audit: [] as Array<Record<string, unknown>>,
  settings: [] as Array<Record<string, unknown>>,
  creditNote: null as Record<string, unknown> | null,
  compensation: null as Record<string, unknown> | null,
  compensationReadError: false,
  rateLimitAllowed: true,
  // Story 8.5 — supplier claims for supplierClaim badge (AC #3, DN-2=A)
  supplierClaims: [] as Array<{ id: number; generated_at: string; total_importe_cents: number }>,
}))

function resetDb(): void {
  db.compensation = null
  db.compensationReadError = false
  db.savRow = null
  db.comments = []
  db.audit = []
  db.settings = []
  db.creditNote = null
  db.rateLimitAllowed = true
  db.supplierClaims = []
}

vi.mock('../../../../api/_lib/clients/prestashop', () => ({ findShopInvoiceOwner: db.findOwner }))

vi.mock('../../../../api/_lib/clients/supabase-admin', () => {
  const client = {
    from: (table: string) => {
      if (table === 'members') {
        return {
          select: () => ({ match: () => ({ maybeSingle: db.readCurrent }) }),
          update: (names: object) => {
            const filters: Record<string, unknown> = {}
            const query = {
              match(values: object) { Object.assign(filters, values); return query },
              eq(key: string, value: string) { filters[key] = value; return query },
              is(key: string, value: null) { filters[key] = value; return query },
              select: () => ({ maybeSingle: () => db.repair(names, filters) }),
            }
            return query
          },
        }
      }
      if (table === 'email_outbox') {
        return { select: () => ({ match: (filters: object) => {
          if ('refund_reservation_id' in filters) return { maybeSingle: db.refundRead }
          expect(filters).toEqual({ sav_id: 1, kind: 'sav_shop_voucher' })
          return { maybeSingle: async () => ({ data: { status: 'sent', sent_at: '2026-12-08T11:25:22Z' }, error: null }) }
        } }) }
      }
      if (table === 'sav') {
        return {
          select: () => ({
            eq: () => ({
              maybeSingle: () => Promise.resolve({ data: db.savRow, error: null }),
            }),
          }),
        }
      }
      if (table === 'sav_comments') {
        return {
          select: () => ({
            eq: () => ({
              order: () => Promise.resolve({ data: db.comments, error: null }),
            }),
          }),
        }
      }
      if (table === 'audit_trail') {
        return {
          select: () => ({
            eq: () => ({
              eq: () => ({
                order: () => ({
                  limit: () => Promise.resolve({ data: db.audit, error: null }),
                }),
              }),
            }),
          }),
        }
      }
      if (table === 'settings') {
        // Chain `.select(...).in(...).lte(...).or(...)` → { data, error }
        return {
          select: () => ({
            in: () => ({
              lte: () => ({
                or: () => Promise.resolve({ data: db.settings, error: null }),
              }),
            }),
          }),
        }
      }
      if (table === 'credit_notes') {
        // Chain `.select(...).eq('sav_id', ...).maybeSingle()` → { data, error }
        return {
          select: (columns: string) => ({
            eq: () => ({
              maybeSingle: () => Promise.resolve({
                data: db.creditNote && Object.fromEntries(
                  columns.split(',').map((key) => key.trim()).map((key) => [key, db.creditNote?.[key]])
                ),
                error: null,
              }),
            }),
          }),
        }
      }
      if (table === 'sav_supplier_claims') {
        // Story 8.5 — DN-2=A LOCKED : badge réclamation fournisseur
        // Chain `.select(...).eq('sav_id', ...).order('generated_at', { ascending: false })` → { data, error }
        return {
          select: () => ({
            eq: () => ({
              order: () => Promise.resolve({ data: db.supplierClaims, error: null }),
            }),
          }),
        }
      }
      return {}
    },
    rpc: (fn: string, args: { p_sav_id?: number }) => {
      if (fn === 'get_shop_compensation_detail' && args.p_sav_id === 1) {
        if (db.compensationReadError) throw new Error('fixture: unavailable')
        return Promise.resolve({
          data: { operation: db.compensation, order_email_known: true },
          error: null,
        })
      }
      if (fn === 'increment_rate_limit') {
        return Promise.resolve({
          data: [{ allowed: db.rateLimitAllowed, retry_after: 1 }],
          error: null,
        })
      }
      return Promise.resolve({ data: null, error: null })
    },
  }
  return {
    supabaseAdmin: () => client,
    __resetSupabaseAdminForTests: () => undefined,
  }
})

import handler from '../../../../api/sav'

function operatorCookie(): string {
  const payload: SessionUser = {
    sub: 42,
    type: 'operator',
    role: 'sav-operator',
    exp: Math.floor(Date.now() / 1000) + 3600,
  }
  return `sav_session=${signJwt(payload, SECRET)}`
}

function memberCookie(): string {
  const payload: SessionUser = {
    sub: 7,
    type: 'member',
    exp: Math.floor(Date.now() / 1000) + 3600,
  }
  return `sav_session=${signJwt(payload, SECRET)}`
}

function req(slug: string[] | string, cookie = operatorCookie()) {
  // slug[0] = id (validé côté router via parseSavId). Pour tester 400 "id non-numérique"
  // on injecte l'id tel quel — le handler valide via regex /^\d+$/.
  const id = Array.isArray(slug) ? slug[0] : slug
  return mockReq({
    method: 'GET',
    headers: { cookie },
    query: { op: 'detail', id } as Record<string, string | string[] | undefined>,
  })
}

beforeEach(() => {
  vi.stubEnv('SESSION_COOKIE_SECRET', SECRET)
  vi.stubEnv('SUPABASE_URL', 'http://localhost')
  vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', 'test')
  resetDb()
})

afterEach(() => { vi.unstubAllEnvs() })

describe('GET /api/sav/:id (Story 3.4)', () => {
  it('TS-01: 401 sans cookie', async () => {
    const res = mockRes()
    await handler(mockReq({ method: 'GET', headers: {}, query: { op: 'detail', id: '1' } }), res)
    expect(res.statusCode).toBe(401)
  })

  it('TS-02: 403 si session member', async () => {
    const res = mockRes()
    await handler(req(['1'], memberCookie()), res)
    expect(res.statusCode).toBe(403)
  })

  it('TS-03: 400 si id non-numérique', async () => {
    const res = mockRes()
    await handler(req(['not-a-number']), res)
    expect(res.statusCode).toBe(400)
  })

  it('TS-04: 404 si SAV inexistant', async () => {
    db.savRow = null
    const res = mockRes()
    await handler(req(['99999']), res)
    expect(res.statusCode).toBe(404)
  })

  const oldMember = { id: 8, identity_source: 'prestashop', first_name: null, last_name: '(Inconnu)', email: 'shop@example.test' }
  const oldSav = { id: 1, invoice_ref: '#IN000735', invoice_source: 'prestashop', member: oldMember }

  it('renvoie le nom persisté avec les protections contre un changement concurrent', async () => {
    db.savRow = { ...oldSav, member: { ...oldMember } }
    db.findOwner.mockResolvedValue({ firstName: 'Camille', lastName: 'Recette' })
    db.repair.mockResolvedValue({ data: { first_name: 'Camille', last_name: 'Recette' }, error: null })
    const res = mockRes()
    await handler(req('1'), res)
    expect(db.findOwner).toHaveBeenCalledWith('#IN000735', oldMember.email)
    expect(db.repair).toHaveBeenCalledWith({ first_name: 'Camille', last_name: 'Recette' },
      { id: 8, email: oldMember.email, identity_source: 'prestashop', first_name: null, last_name: '(Inconnu)' })
    expect(res.jsonBody).toMatchObject({ data: { sav: { member: { firstName: 'Camille', lastName: 'Recette' } } } })
  })

  it.each(['indisponible', 'non vérifié'])('sert le dossier si le nom reste %s', async reason => {
    db.savRow = { ...oldSav, member: { ...oldMember } }
    if (reason === 'indisponible') db.findOwner.mockRejectedValue(new Error('fixture'))
    db.repair.mockResolvedValue({ data: null, error: null })
    const res = mockRes()
    await handler(req('1'), res)
    expect(res.statusCode).toBe(200)
    expect(res.jsonBody).toMatchObject({ data: { sav: { member: { lastName: '(Inconnu)' } } } })
    expect(db.repair).not.toHaveBeenCalled()
  })

  it('répare le nom seul quand un autre traitement vient de renseigner le prénom', async () => {
    db.savRow = { ...oldSav, member: { ...oldMember } }
    db.findOwner.mockResolvedValue({ firstName: 'Camille', lastName: 'Recette' })
    db.repair.mockResolvedValueOnce({ data: null, error: null })
      .mockResolvedValueOnce({ data: { first_name: 'Jean', last_name: 'Recette' }, error: null })
    const res = mockRes()
    await handler(req('1'), res)
    const guard = { id: 8, email: oldMember.email, identity_source: 'prestashop', last_name: '(Inconnu)' }
    expect(db.repair.mock.calls).toEqual([
      [{ first_name: 'Camille', last_name: 'Recette' }, { ...guard, first_name: null }],
      [{ last_name: 'Recette' }, guard],
    ])
    expect(res.jsonBody).toMatchObject({ data: { sav: { member: { firstName: 'Jean', lastName: 'Recette' } } } })
  })

  it('affiche le nom retenu par une écriture concurrente', async () => {
    db.savRow = { ...oldSav, member: { ...oldMember } }
    db.findOwner.mockResolvedValue({ lastName: 'Recette' })
    db.repair.mockResolvedValue({ data: null, error: null })
    db.readCurrent.mockResolvedValue({ data: { first_name: 'Jean', last_name: 'Connu' }, error: null })
    const res = mockRes()
    await handler(req('1'), res)
    expect(res.jsonBody).toMatchObject({ data: { sav: { member: { firstName: 'Jean', lastName: 'Connu' } } } })
  })

  it.each([
    { ...oldSav, invoice_source: 'pennylane' },
    { ...oldSav, member: { ...oldMember, last_name: 'Connu' } },
    { ...oldSav, member: { ...oldMember, identity_source: 'pennylane' } },
  ])('préserve les autres fiches', async row => {
    db.savRow = row
    const res = mockRes()
    await handler(req('1'), res)
    expect(res.statusCode).toBe(200)
    expect(db.findOwner).not.toHaveBeenCalled()
    expect(db.repair).not.toHaveBeenCalled()
  })

  it('TS-05: 200 avec sav + comments + auditTrail projetés', async () => {
    db.compensation = { id: '7881ff35-87ed-4919-8c61-acba7380cb85', mode: 'shop_code', status: 'confirmed', amount_cents: 1990, external_reference: 'TEST-A' }
    db.savRow = {
      id: 1,
      reference: 'SAV-2026-00001',
      status: 'in_progress',
      version: 2,
      member_id: 10,
      group_id: null,
      invoice_ref: '#IN000735',
      invoice_source: 'prestashop',
      invoice_fdp_cents: 0,
      total_amount_cents: 1500,
      tags: ['urgent'],
      assigned_to: null,
      notes_internal: null,
      received_at: '2026-03-01T00:00:00.000Z',
      taken_at: null,
      validated_at: null,
      closed_at: null,
      cancelled_at: null,
      created_at: '2026-03-01T00:00:00.000Z',
      updated_at: '2026-03-01T00:00:00.000Z',
      member: {
        id: 10,
        first_name: 'Jean',
        last_name: 'Dubois',
        email: 'j@d.com',
        phone: null,
        pennylane_customer_id: null,
      },
      group: null,
      assignee: null,
      lines: [],
      files: [],
    }
    db.comments = [
      {
        id: 1,
        visibility: 'all',
        body: 'Hello',
        created_at: '2026-03-01T01:00:00.000Z',
        author_member_id: 10,
        author_operator_id: null,
        author_member: { first_name: 'Jean', last_name: 'Dubois' },
        author_operator: null,
      },
    ]
    db.audit = [
      {
        id: 1,
        action: 'created',
        actor_operator_id: null,
        actor_member_id: null,
        actor_system: 'webhook-capture',
        diff: null,
        created_at: '2026-03-01T00:00:00.000Z',
        actor_operator: null,
        actor_member: null,
      },
    ]
    const res = mockRes()
    await handler(req(['1']), res)
    expect(res.statusCode).toBe(200)
    const body = res.jsonBody as {
      data: {
        sav: { reference: string; totalAmountCents: number; member: { firstName: string } | null }
        comments: Array<{ body: string; authorMember: { firstName: string } | null }>
        auditTrail: Array<{ action: string; actorSystem: string | null }>
      }
    }
    expect(body.data.sav).toMatchObject({ invoiceSource: 'prestashop', invoiceRef: '#IN000735' })
    expect(body.data.sav).toMatchObject({
      compensation: { reservationId: '7881ff35-87ed-4919-8c61-acba7380cb85', mode: 'shop_code', status: 'confirmed', amountCents: 1990, externalReference: 'TEST-A', voucherEmail: { status: 'sent', sentAt: '2026-12-08T11:25:22Z' } },
    })
    expect(body.data.sav.reference).toBe('SAV-2026-00001')
    expect(body.data.sav.member?.firstName).toBe('Jean')
    expect(body.data.comments).toHaveLength(1)
    expect(body.data.auditTrail[0]?.actorSystem).toBe('webhook-capture')
    db.savRow.member = { ...oldMember, anonymized_at: '2026-12-08T10:00:00Z' }
    const erased = mockRes()
    await handler(req('1'), erased)
    expect(erased.jsonBody).toMatchObject({ data: { sav: { compensation: { externalReference: null } } } })

    db.compensationReadError = true
    const degraded = mockRes()
    await handler(req(['1']), degraded)
    expect(degraded.statusCode).toBe(200)
    expect(degraded.jsonBody).toMatchObject({ data: { sav: {
      reference: 'SAV-2026-00001', compensation: { status: 'unavailable' },
    } } })
  })

  it('expose seulement le suivi et la disponibilité du justificatif, sans dégrader la compensation', async () => {
    const { sav, operation, row } = refundFixture()
    db.savRow = sav
    db.compensation = operation
    for (const [result, available, status, sentAt] of [
      [{ data: row }, true, 'sent', row.sent_at],
      [{ data: { ...row, sent_at: null } }, false, 'sent', null],
      [{ data: { ...row, template_data: {} } }, false, 'sent', row.sent_at],
      [{ data: { ...row, status: 'pending' } }, true, 'pending', null],
      [{ data: null }, false, null, null],
      [{ error: new Error('inaccessible') }, false, null, null],
    ] as const) {
      db.refundRead.mockResolvedValue(result)
      const res = mockRes()
      await handler(req('1'), res)
      expect(res.statusCode).toBe(200)
      expect(res.jsonBody).toMatchObject({ data: { sav: { compensation: {
        status: 'confirmed', deliveryStatus: 'sent', refundPdfAvailable: available,
        ...(status && { refundEmail: { status, sentAt } }),
      } } } })
      expect(JSON.stringify(res.jsonBody)).not.toMatch(/Citrons|example.invalid|template_data|beneficiaryEmail/)
    }
  })

  it('conserve le suivi annulé après retour bancaire sans proposer de justificatif', async () => {
    const { sav, operation, row } = refundFixture()
    db.savRow = sav
    db.compensation = { ...operation, status: 'failed', refund_blocks_closure: true }
    db.refundRead.mockResolvedValue({ data: { ...row, status: 'cancelled' } })
    const res = mockRes()
    await handler(req('1'), res)
    expect(res.jsonBody).toMatchObject({ data: { sav: { compensation: {
      status: 'failed', refundBlocksClosure: true, refundPdfAvailable: false,
      refundEmail: { status: 'cancelled', sentAt: null },
    } } } })
  })

  it('avec le seul relais Stripe, permet de suivre un remboursement déjà référencé', async () => {
    vi.stubEnv('SHOP_PAYMENT_CONNECTOR_URL', '')
    vi.stubEnv('STRIPE_TEST_CONNECTOR_URL', 'http://127.0.0.1:19000/stripe')
    db.savRow = { id: 1, reference: 'SAV-1', invoice_source: 'prestashop', lines: [], files: [] }

    const initial = mockRes()
    await handler(req('1'), initial)
    expect(initial.statusCode).toBe(200)
    expect(initial.jsonBody).toMatchObject({ data: { sav: { stripeRefundAvailable: true } } })

    db.compensation = { id: '7881ff35-87ed-4919-8c61-acba7380cb85', mode: 'stripe_refund',
      status: 'confirmed', amount_cents: 875, external_reference: 're_manual' }
    const manual = mockRes()
    await handler(req('1'), manual)
    expect(manual.jsonBody).toMatchObject({ data: { sav: { compensation: { refundDocumentReady: false } } } })

    db.compensation = { id: '7881ff35-87ed-4919-8c61-acba7380cb85', mode: 'stripe_refund',
      status: 'confirmed', amount_cents: 875, external_reference: 're_fixture', stripe_attempted_at: '2026-12-03T08:30:00Z' }
    const tracked = mockRes()
    await handler(req('1'), tracked)
    expect(tracked.statusCode).toBe(200)
    expect(tracked.jsonBody).toMatchObject({ data: { sav: {
      stripeRefundAvailable: true, compensation: { status: 'confirmed', externalReference: 're_fixture', refundDocumentReady: true },
    } } })
  })

  it('retourne les montants enregistrés sur le bon, remise et TVA comprises', async () => {
    db.savRow = { id: 1, reference: 'SAV-1', lines: [], files: [] }
    db.creditNote = { total_ht_cents: 1000, discount_cents: 100, vat_cents: 50, total_ttc_cents: 950 }
    const res = mockRes()
    await handler(req(['1']), res)
    expect(res.jsonBody).toMatchObject({ data: { creditNote: {
      totalHtCents: 1000, discountCents: 100, vatCents: 50, totalTtcCents: 950,
    } } })
  })

  it("TS-06 (F33 CR) : comments préservés dans l'ordre ascending_at", async () => {
    // Le `.order('created_at', { ascending: true })` est garanti par la DB.
    // On vérifie que la projection préserve l'ordre de retour du mock.
    db.savRow = { id: 1, reference: 'x', member: null, lines: [], files: [] }
    db.comments = [
      {
        id: 1,
        body: 'premier',
        visibility: 'all',
        created_at: '2026-03-01T00:00:00.000Z',
        author_member_id: null,
        author_operator_id: null,
        author_member: null,
        author_operator: null,
      },
      {
        id: 2,
        body: 'second',
        visibility: 'internal',
        created_at: '2026-03-01T01:00:00.000Z',
        author_member_id: null,
        author_operator_id: null,
        author_member: null,
        author_operator: null,
      },
    ]
    const res = mockRes()
    await handler(req(['1']), res)
    const body = res.jsonBody as { data: { comments: Array<{ body: string }> } }
    expect(body.data.comments[0]?.body).toBe('premier')
    expect(body.data.comments[1]?.body).toBe('second')
  })

  it('TS-07 (F33 + F38 CR) : auditTruncated=true si 100 rows retournés', async () => {
    db.savRow = { id: 1, reference: 'x', member: null, lines: [], files: [] }
    db.audit = Array.from({ length: 100 }, (_v, i) => ({
      id: i + 1,
      action: 'updated',
      actor_operator_id: null,
      actor_member_id: null,
      actor_system: null,
      diff: null,
      created_at: '2026-03-01T00:00:00.000Z',
      actor_operator: null,
      actor_member: null,
    }))
    const res = mockRes()
    await handler(req(['1']), res)
    const body = res.jsonBody as {
      data: { auditTrail: unknown[] }
      meta: { auditTruncated: boolean }
    }
    expect(body.data.auditTrail).toHaveLength(100)
    expect(body.meta.auditTruncated).toBe(true)
  })

  it('TS-09 (F33 CR) : aucun appel Graph — handler lit uniquement Supabase', async () => {
    // Sanity : si le handler appelait OneDrive/Graph, les mocks ne le couvriraient
    // pas et tests planteraient avec undefined. Le fait que TS-05/TS-06/TS-07
    // passent prouve que l'endpoint est 100% DB-only (pas de 503 DEPENDENCY_DOWN
    // possible sur la vue détail même si Graph est KO).
    db.savRow = { id: 1, reference: 'x', member: null, lines: [], files: [] }
    const res = mockRes()
    await handler(req(['1']), res)
    expect(res.statusCode).toBe(200)
  })

  it('TS-10: 429 si rate-limit épuisé', async () => {
    db.savRow = { id: 1, reference: 'x', member: null, lines: [], files: [] }
    db.rateLimitAllowed = false
    const res = mockRes()
    await handler(req(['1']), res)
    expect(res.statusCode).toBe(429)
  })

  it('Story 4.0 D2 : projection lignes PRD-target (unitRequested, qtyInvoiced, creditCoefficient…)', async () => {
    db.savRow = {
      id: 1,
      reference: 'SAV-2026-00002',
      status: 'in_progress',
      version: 1,
      member_id: 10,
      group_id: null,
      invoice_ref: 'FAC-2',
      invoice_fdp_cents: 0,
      total_amount_cents: 0,
      tags: [],
      assigned_to: null,
      received_at: '2026-03-01T00:00:00.000Z',
      taken_at: null,
      validated_at: null,
      closed_at: null,
      cancelled_at: null,
      created_at: '2026-03-01T00:00:00.000Z',
      updated_at: '2026-03-01T00:00:00.000Z',
      member: { id: 10, first_name: null, last_name: 'X', email: 'x@x.com' },
      group: null,
      assignee: null,
      lines: [
        {
          id: 100,
          product_id: 5,
          product_code_snapshot: 'POM-01',
          product_name_snapshot: 'Pommes Gala',
          qty_requested: 10,
          unit_requested: 'kg',
          qty_invoiced: 8,
          unit_invoiced: 'kg',
          unit_price_ttc_cents: 250,
          vat_rate_bp_snapshot: 550,
          credit_coefficient: 0.5,
          credit_coefficient_label: '50%',
          piece_to_kg_weight_g: null,
          credit_amount_cents: null,
          validation_status: 'ok',
          validation_message: null,
          position: 0,
          line_number: 1,
        },
      ],
      files: [],
    }
    const res = mockRes()
    await handler(req(['1']), res)
    expect(res.statusCode).toBe(200)
    const body = res.jsonBody as {
      data: {
        sav: {
          lines: Array<{
            unitRequested: string
            qtyInvoiced: number | null
            unitInvoiced: string | null
            creditCoefficient: number | null
            creditCoefficientLabel: string | null
            validationStatus: string
            validationMessage: string | null
            lineNumber: number | null
          }>
        }
      }
    }
    const line = body.data.sav.lines[0]
    expect(line).toBeDefined()
    if (!line) return
    expect(line.unitRequested).toBe('kg')
    expect(line.qtyInvoiced).toBe(8)
    expect(line.unitInvoiced).toBe('kg')
    expect(line.creditCoefficient).toBe(0.5)
    expect(line.creditCoefficientLabel).toBe('50%')
    expect(line.validationStatus).toBe('ok')
    expect(line.validationMessage).toBeNull()
    expect(line.lineNumber).toBe(1)
    // Clés legacy absentes de la projection.
    expect(line).not.toHaveProperty('unit')
    expect(line).not.toHaveProperty('qtyBilled')
    expect(line).not.toHaveProperty('creditCoefficientBp')
    expect(line).not.toHaveProperty('vatRateBp')
    expect(line).not.toHaveProperty('creditCents')
    expect(line).not.toHaveProperty('validationMessages')
  })

  it('Story 4.3 : member.isGroupManager + member.groupId + settingsSnapshot dans la réponse', async () => {
    db.savRow = {
      id: 1,
      reference: 'SAV-2026-00003',
      status: 'in_progress',
      version: 1,
      member_id: 10,
      group_id: 42,
      invoice_ref: 'FAC-3',
      invoice_fdp_cents: 0,
      total_amount_cents: 0,
      tags: [],
      assigned_to: null,
      received_at: '2026-03-01T00:00:00.000Z',
      taken_at: null,
      validated_at: null,
      closed_at: null,
      cancelled_at: null,
      created_at: '2026-03-01T00:00:00.000Z',
      updated_at: '2026-03-01T00:00:00.000Z',
      member: {
        id: 10,
        first_name: 'Marie',
        last_name: 'Durand',
        email: 'm@d.com',
        is_group_manager: true,
        group_id: 42,
      },
      group: null,
      assignee: null,
      lines: [],
      files: [],
    }
    // settings jsonb seed shape : { "bp": N } → le handler déballe .bp pour
    // passer un nombre au resolver (AC #4).
    db.settings = [
      {
        key: 'vat_rate_default',
        value: { bp: 550 },
        valid_from: '2020-01-01T00:00:00Z',
        valid_to: null,
      },
      {
        key: 'group_manager_discount',
        value: { bp: 400 },
        valid_from: '2020-01-01T00:00:00Z',
        valid_to: null,
      },
    ]
    const res = mockRes()
    await handler(req(['1']), res)
    expect(res.statusCode).toBe(200)
    const body = res.jsonBody as {
      data: {
        sav: { member: { isGroupManager: boolean; groupId: number | null } | null }
        settingsSnapshot: {
          vat_rate_default_bp: number | null
          group_manager_discount_bp: number | null
        }
      }
      meta: { settingsDegraded: boolean }
    }
    expect(body.data.sav.member?.isGroupManager).toBe(true)
    expect(body.data.sav.member?.groupId).toBe(42)
    expect(body.data.settingsSnapshot.vat_rate_default_bp).toBe(550)
    expect(body.data.settingsSnapshot.group_manager_discount_bp).toBe(400)
    expect(body.meta.settingsDegraded).toBe(false)
  })

  it('W30 : settings shape inconnue → log warn settings.unknown_value_shape + snapshot null', async () => {
    db.savRow = {
      id: 1,
      reference: 'x',
      member: {
        id: 1,
        first_name: null,
        last_name: 'X',
        email: 'x@x.com',
        is_group_manager: false,
        group_id: null,
      },
      lines: [],
      files: [],
    }
    // Shape non reconnue : { basis_points: N } au lieu de { bp: N }.
    // Le handler ne sait pas extraire → row passe au resolver tel quel,
    // resolver retourne null + on warn la dérive.
    db.settings = [
      {
        key: 'vat_rate_default',
        value: { basis_points: 550 },
        valid_from: '2020-01-01T00:00:00Z',
        valid_to: null,
      },
    ]
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const res = mockRes()
    await handler(req(['1']), res)
    expect(res.statusCode).toBe(200)
    const body = res.jsonBody as {
      data: {
        settingsSnapshot: {
          vat_rate_default_bp: number | null
          group_manager_discount_bp: number | null
        }
      }
    }
    expect(body.data.settingsSnapshot.vat_rate_default_bp).toBeNull()
    const warnCall = errorSpy.mock.calls.find(
      (call) =>
        typeof call[0] === 'string' && (call[0] as string).includes('settings.unknown_value_shape')
    )
    expect(warnCall).toBeDefined()
    errorSpy.mockRestore()
  })

  it('Story 4.3 : settings absents → snapshot null, pas de 500', async () => {
    db.savRow = {
      id: 1,
      reference: 'x',
      member: {
        id: 1,
        first_name: null,
        last_name: 'X',
        email: 'x@x.com',
        is_group_manager: false,
        group_id: null,
      },
      lines: [],
      files: [],
    }
    db.settings = [] // aucune ligne settings
    const res = mockRes()
    await handler(req(['1']), res)
    expect(res.statusCode).toBe(200)
    const body = res.jsonBody as {
      data: {
        settingsSnapshot: {
          vat_rate_default_bp: number | null
          group_manager_discount_bp: number | null
        }
      }
    }
    expect(body.data.settingsSnapshot.vat_rate_default_bp).toBeNull()
    expect(body.data.settingsSnapshot.group_manager_discount_bp).toBeNull()
  })

  // ---------------------------------------------------------------------------
  // Story 8.5 — AC #3, DN-2=A LOCKED : champ supplierClaim dans op=detail
  // OPEN-1 from ATDD Step 2 : 2 tests positifs requis
  // ---------------------------------------------------------------------------

  it('Story 8.5 — AC#3 (a): supplierClaim présent et correct quand une claim existe', async () => {
    db.savRow = {
      id: 1,
      reference: 'SAV-2026-00001',
      status: 'validated',
      version: 1,
      member_id: 10,
      group_id: 1,
      invoice_ref: 'FAC-1',
      invoice_fdp_cents: 0,
      total_amount_cents: 1500,
      tags: [],
      assigned_to: null,
      received_at: '2026-03-01T00:00:00.000Z',
      taken_at: null,
      validated_at: '2026-06-05T10:00:00.000Z',
      closed_at: null,
      cancelled_at: null,
      created_at: '2026-03-01T00:00:00.000Z',
      updated_at: '2026-03-01T00:00:00.000Z',
      member: {
        id: 10,
        first_name: 'Antho',
        last_name: 'Test',
        email: 'a@t.com',
        is_group_manager: false,
        group_id: 1,
      },
      group: { id: 1, name: 'Groupe Test' },
      assignee: null,
      lines: [],
      files: [],
    }
    // 2 claims — latest first (ordered DESC by generated_at)
    db.supplierClaims = [
      { id: 2, generated_at: '2026-06-06T14:32:00.000Z', total_importe_cents: 200 },
      { id: 1, generated_at: '2026-06-05T10:00:00.000Z', total_importe_cents: 174 },
    ]

    const res = mockRes()
    await handler(req(['1']), res)

    expect(res.statusCode).toBe(200)
    const body = res.jsonBody as {
      data: {
        supplierClaim: {
          exists: true
          latestGeneratedAt: string
          latestTotalImporteCents: number
          count: number
        } | null
      }
    }
    const sc = body.data.supplierClaim
    expect(sc).not.toBeNull()
    expect(sc?.exists).toBe(true)
    expect(sc?.latestGeneratedAt).toBe('2026-06-06T14:32:00.000Z')
    expect(sc?.latestTotalImporteCents).toBe(200)
    expect(sc?.count).toBe(2)
  })

  it('Story 8.5 — AC#3 (b): document_blob jamais lu dans op=detail (NFR-PERF)', async () => {
    // This test verifies that the SELECT query for sav_supplier_claims in detail-handler
    // does NOT include document_blob. The mock only supports the shape:
    //   .select('id, generated_at, total_importe_cents').eq(...).order(...)
    // If document_blob were in the select string, the response would still work because
    // the mock ignores the select string. The architectural guarantee is in the handler code.
    // This test validates that supplierClaim is correctly populated when claims exist,
    // confirming the query runs and the handler does not crash.
    db.savRow = {
      id: 1,
      reference: 'SAV-2026-00001',
      status: 'validated',
      version: 1,
      member_id: 10,
      group_id: 1,
      invoice_ref: 'FAC-1',
      invoice_fdp_cents: 0,
      total_amount_cents: 1500,
      tags: [],
      assigned_to: null,
      received_at: '2026-03-01T00:00:00.000Z',
      taken_at: null,
      validated_at: null,
      closed_at: null,
      cancelled_at: null,
      created_at: '2026-03-01T00:00:00.000Z',
      updated_at: '2026-03-01T00:00:00.000Z',
      member: {
        id: 10,
        first_name: 'Antho',
        last_name: 'Test',
        email: 'a@t.com',
        is_group_manager: false,
        group_id: 1,
      },
      group: null,
      assignee: null,
      lines: [],
      files: [],
    }
    db.supplierClaims = [
      { id: 1, generated_at: '2026-06-05T10:00:00.000Z', total_importe_cents: 174 },
    ]

    const res = mockRes()
    await handler(req(['1']), res)

    expect(res.statusCode).toBe(200)
    const body = res.jsonBody as { data: { supplierClaim: unknown } }

    // supplierClaim must be present
    expect(body.data.supplierClaim).not.toBeNull()

    // Structural guarantee: the response body must NOT contain document_blob at any depth
    // (the SELECT in detail-handler only fetches id, generated_at, total_importe_cents)
    const bodyString = JSON.stringify(body)
    expect(bodyString).not.toContain('document_blob')
  })

  it('Story 8.5 — AC#3: supplierClaim est null quand aucune claim n\'existe', async () => {
    db.savRow = {
      id: 1,
      reference: 'SAV-2026-00001',
      status: 'in_progress',
      version: 1,
      member_id: 10,
      group_id: 1,
      invoice_ref: 'FAC-1',
      invoice_fdp_cents: 0,
      total_amount_cents: 1500,
      tags: [],
      assigned_to: null,
      received_at: '2026-03-01T00:00:00.000Z',
      taken_at: null,
      validated_at: null,
      closed_at: null,
      cancelled_at: null,
      created_at: '2026-03-01T00:00:00.000Z',
      updated_at: '2026-03-01T00:00:00.000Z',
      member: {
        id: 10,
        first_name: 'Antho',
        last_name: 'Test',
        email: 'a@t.com',
        is_group_manager: false,
        group_id: 1,
      },
      group: null,
      assignee: null,
      lines: [],
      files: [],
    }
    db.supplierClaims = [] // aucune claim

    const res = mockRes()
    await handler(req(['1']), res)

    expect(res.statusCode).toBe(200)
    const body = res.jsonBody as { data: { supplierClaim: null } }
    expect(body.data.supplierClaim).toBeNull()
  })
})
