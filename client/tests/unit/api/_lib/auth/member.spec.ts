import { describe, expect, it, vi } from 'vitest'
import { findActiveMemberByEmail } from '../../../../../api/_lib/auth/member'

const query = vi.hoisted(() => ({
  select: vi.fn(),
  eq: vi.fn(),
  is: vi.fn(),
  order: vi.fn(),
  limit: vi.fn(),
  maybeSingle: vi.fn(),
}))
vi.mock('../../../../../api/_lib/clients/supabase-admin', () => ({
  supabaseAdmin: () => ({ from: () => query }),
}))

describe('identité du lien de connexion', () => {
  it('demande le premier membre actif de cette adresse dans l’ordre Pennylane puis boutique', async () => {
    for (const step of [query.select, query.eq, query.is, query.order, query.limit]) {
      step.mockReturnValue(query)
    }
    const member = { id: 2, email: 'shared@example.test' }
    query.maybeSingle.mockResolvedValue({ data: member, error: null })
    expect(await findActiveMemberByEmail(member.email)).toEqual(member)
    expect(query.eq).toHaveBeenCalledWith('email', member.email)
    expect(query.is).toHaveBeenCalledWith('anonymized_at', null)
    expect(query.order).toHaveBeenCalledWith('identity_source', { ascending: true })
    expect(query.limit).toHaveBeenCalledWith(1)
  })
})
