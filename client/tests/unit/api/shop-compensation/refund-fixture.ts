export function refundFixture() {
  const sav = { id: 1, reference: 'SAV-2026-00001', invoice_source: 'prestashop', invoice_ref: '#FA000741',
    member_id: 3, member: { anonymized_at: null }, lines: [], files: [] }
  const operation = { id: '7881ff35-87ed-4919-8c61-acba7380cb85', sav_id: 1, mode: 'stripe_refund',
    status: 'confirmed', amount_cents: 1055, external_reference: 're_fixture', manual_test_mode: false,
    confirmed_at: '2026-12-08T11:00:00Z', manual_delivery_status: 'sent' }
  const snapshot = { savId: 1, savReference: sav.reference, invoiceReference: sav.invoice_ref,
    memberId: 3, beneficiaryEmail: 'fixture@example.invalid', totalAmountCents: 1055,
    refundReference: operation.external_reference, confirmedAt: operation.confirmed_at, testMode: false, manual: true,
    lines: [{ name: 'Citrons', code: null, quantity: 1, unit: 'kg', unitNetCents: 1000, coefficient: 1,
      netCents: 1000, rateBp: 550, taxCents: 55 }] }
  const row = { status: 'sent', sent_at: '2026-12-08T11:25:22Z', recipient_member_id: 3,
    recipient_operator_id: null, recipient_email: snapshot.beneficiaryEmail, template_data: snapshot }
  return { sav, operation, row, snapshot }
}
