import { afterEach, describe, expect, it, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import InvoiceDetails from '../../../../../src/features/sav/views/InvoiceDetails.vue'

describe('InvoiceDetails navigation guards', () => {
  it.each(['beforeRouteLeave', 'beforeRouteUpdate'])(
    '%s relaie le refus de quitter du formulaire SAV',
    (guardName) => {
      const confirmLeave = vi.fn(() => false)
      const context = {
        $refs: { savItemsList: { confirmLeave } },
        confirmSavLeave: InvoiceDetails.methods.confirmSavLeave,
      }

      expect(InvoiceDetails[guardName].call(context)).toBe(false)
      expect(confirmLeave).toHaveBeenCalledOnce()
    }
  )

  it('transmet l’identifiant et la référence reçus à la confirmation', () => {
    const push = vi.fn()
    InvoiceDetails.methods.handleSavSubmission.call({ $router: { push } }, {
      savId: 84, reference: 'SAV-TEST-84',
    })
    expect(push).toHaveBeenCalledWith({
      name: 'SavConfirmation',
      state: { savReceived: true, savId: 84, savReference: 'SAV-TEST-84' },
    })
  })

  it('autorise la navigation si le composant SAV n’est pas monté', () => {
    expect(InvoiceDetails.methods.confirmSavLeave.call({ $refs: {} })).toBe(true)
  })
})

describe('InvoiceDetails référence de la facture', () => {
  afterEach(() => window.history.replaceState(null, ''))

  it.each(['#FA000042', 'F-2026-1'])('lit la facture et l’adresse hors URL pour %s', (ref) => {
    const invoice = { invoice_number: ref, line_items: [{ label: 'Pommes', quantity: 3 }] }
    window.history.replaceState({ invoiceNumber: ref, email: 'test@example.invalid', webhookResponse: JSON.stringify(invoice) }, '')
    const wrapper = mount(InvoiceDetails, {
      global: { mocks: { $route: { query: {} } }, stubs: { WebhookItemsList: true } },
    })
    expect(wrapper.text()).toContain(ref)
    expect(wrapper.text()).toContain('test@example.invalid')
    expect(wrapper.getComponent({ name: 'WebhookItemsList' }).props('items')).toEqual(invoice.line_items)
  })

  it('propose de relancer la recherche si la page est ouverte directement', () => {
    const wrapper = mount(InvoiceDetails, {
      global: { mocks: { $route: { query: {} } }, stubs: { WebhookItemsList: true } },
    })
    expect(wrapper.get('[role="alert"]').text()).toContain('Aucune donnée de facture')
    expect(wrapper.get('router-link').attributes('to')).toBe('/')
    expect(wrapper.findComponent({ name: 'WebhookItemsList' }).exists()).toBe(false)
  })

  it.each(['#FA000042', '#IN000042'])('présente les lignes facturées par la boutique pour %s', (ref) => {
    const invoice = { invoice_number: ref, source: 'prestashop', line_items: [{ label: 'Participation préparation commande', quantity: 1 }] }
    const wrapper = mount(InvoiceDetails, {
      global: {
        mocks: { $route: { query: { webhookResponse: JSON.stringify(invoice) } } },
        stubs: { WebhookItemsList: true },
      },
    })
    expect(wrapper.text()).toContain(ref)
    expect(wrapper.text()).not.toContain('Non payée')
    expect(wrapper.getComponent({ name: 'WebhookItemsList' }).props('items')).toEqual(invoice.line_items)
  })

  it.each([undefined, '   '])('bloque une facture sans référence exploitable', (invoice_number) => {
    const wrapper = mount(InvoiceDetails, {
      global: {
        mocks: {
          $route: { query: {
            invoiceNumber: 'F-2026-00001',
            webhookResponse: JSON.stringify({ invoice_number, line_items: [{ label: 'Carottes' }] }),
          } },
        },
        stubs: { WebhookItemsList: true },
      },
    })
    expect(wrapper.get('[role="alert"]').text()).toContain('ne contient pas de numéro')
    expect(wrapper.findComponent({ name: 'WebhookItemsList' }).exists()).toBe(false)
    expect(wrapper.get('router-link').attributes('to')).toBe('/')
  })
})
