<template>
  <main class="customer-sav lookup-page">
    <div class="lookup-layout">
      <aside class="lookup-photo">
        <img src="../assets/agrumes.webp" alt="" width="1400" height="2100" fetchpriority="high" />
        <p>Service<br /><em>après-vente.</em></p>
      </aside>
      <div class="lookup-card">
        <section v-if="showAccessForm" class="mb-8" data-test="member-access-form">
          <h2 class="text-2xl font-extrabold mb-3 text-center text-[color:var(--main-orange)]">
            Accéder à mon suivi SAV
          </h2>
          <p class="text-sm text-gray-600 mb-4">
            Saisissez votre adresse e-mail pour recevoir un lien de connexion sécurisé.
          </p>
          <form class="space-y-4" @submit.prevent="requestAccessLink">
            <label for="accessEmail" class="block font-bold text-[color:var(--text-dark)]">
              Adresse e-mail
            </label>
            <input
              id="accessEmail"
              v-model="accessEmail"
              type="email"
              required
              autocomplete="email"
              class="w-full px-4 py-3 border-2 border-[color:var(--main-orange)] rounded-3xl"
            />
            <button type="submit" class="sav-field font-semibold" :disabled="accessLinkSubmitting">
              {{ accessLinkSubmitting ? 'Envoi en cours…' : 'Recevoir mon lien de connexion' }}
            </button>
          </form>
          <p v-if="accessLinkMessage" class="mt-4" role="status" data-test="access-message">
            {{ accessLinkMessage }}
          </p>
        </section>
        <p class="claim-step">Étape 1 sur 3 · La facture</p>
        <h1>Déclarer un problème sur un article</h1>
        <!-- H-10 W95 — Toast inline non-bloquant (remplace les alert() de Story 5.7). -->
        <!-- role="alert" + aria-live="assertive" : annonce immédiate pour screen readers. -->
        <div v-if="toast" role="alert" aria-live="assertive" :class="`toast toast-${toast.kind}`">
          {{ toast.message }}
          <button type="button" class="toast-dismiss" @click="dismissToast" aria-label="Fermer">
            ×
          </button>
        </div>
        <form @submit.prevent="submitForm" class="space-y-4">
          <div>
            <label
              for="invoiceNumber"
              class="block font-bold text-[color:var(--text-dark)] text-[1.08em] mb-1"
            >
              Numéro de facture
            </label>
            <p id="invoice-hint" class="lookup-hint">
              En haut à droite de votre facture, {{ proofMode ? 'au format #FA ou #IN suivi de six chiffres' : 'par exemple F-2026-00001' }}.
            </p>
            <input
              type="text"
              id="invoiceNumber"
              aria-describedby="invoice-hint"
              v-model="invoiceNumber"
              required
              maxlength="32"
              class="sav-field"
            />
          </div>

          <div>
            <label
              for="email"
              class="block font-bold text-[color:var(--text-dark)] text-[1.08em] mb-1"
            >
              Adresse e-mail de facturation
            </label>
            <p id="email-hint" class="lookup-hint">
              Il s'agit de l'adresse mail indiquée sur votre facture.
            </p>
            <input
              type="email"
              id="email"
              aria-describedby="email-hint"
              autocomplete="email"
              v-model="email"
              required
              class="sav-field"
            />
          </div>

          <button type="submit" class="sav-primary">
            Rechercher ma facture <span class="lookup-arrow" aria-hidden="true"></span>
          </button>
        </form>
      </div>
    </div>
    <footer class="photo-credit">Photographie · <a href="https://images.unsplash.com/photo-1547514701-42782101795e" rel="noreferrer">Unsplash</a></footer>
  </main>
</template>

<script>
import '../customer-sav.css'
import { useApiClient } from '../composables/useApiClient.js'
import { safeMemberRedirect } from '@/shared/utils/member-redirect.js'

const apiClient = useApiClient()

export default {
  data() {
    return {
      invoiceNumber: '',
      email: '',
      // H-10 W95 — état toast inline (remplace les alert() bloquants).
      // null = pas de toast visible. kind: 'error' | 'success'.
      toast: null,
      // M-1 — référence au timer en vol pour clearTimeout avant re-déclenchement.
      toastTimer: null,
      accessEmail: '',
      accessLinkSubmitting: false,
      accessLinkMessage: '',
    }
  },
  methods: {
    async requestAccessLink() {
      if (this.accessLinkSubmitting) return
      this.accessLinkSubmitting = true
      this.accessLinkMessage = ''
      try {
        const response = await fetch('/api/auth/magic-link/issue', {
          method: 'POST',
          credentials: 'include',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            email: this.accessEmail.trim(),
            redirect: safeMemberRedirect(this.$route?.query?.redirect),
          }),
        })
        if (!response.ok) throw new Error('MAGIC_LINK_ISSUE_FAILED')
        this.accessLinkMessage =
          'Si un compte existe pour cette adresse, vous recevrez un lien de connexion.'
      } catch {
        this.accessLinkMessage =
          'Le lien ne peut pas être envoyé pour le moment. Merci de réessayer plus tard.'
      } finally {
        this.accessLinkSubmitting = false
      }
    },
    // H-10 W95 PATTERN-H10 — Toast non-bloquant avec auto-dismiss 5s.
    // Durée 5s (vs 4s ErpQueueView) : page publique, utilisateurs moins habitués.
    // M-1 — clearTimeout avant chaque nouvel appel évite le dismiss prématuré
    // par un timer précédent toujours en vol (race 2 erreurs rapprochées).
    showError(message) {
      if (this.toastTimer) clearTimeout(this.toastTimer)
      this.toast = { kind: 'error', message }
      this.toastTimer = setTimeout(() => {
        this.toast = null
        this.toastTimer = null
      }, 5000)
    },
    dismissToast() {
      if (this.toastTimer) clearTimeout(this.toastTimer)
      this.toastTimer = null
      this.toast = null
    },
    async submitForm() {
      const invoiceNumber = (this.invoiceNumber || '').trim().toUpperCase()
      // Story 5.7 — input direct = numéro Pennylane F-YYYY-NNNNN (UX cutover Make).
      const valid = this.proofMode
        ? /^#(?:FA|IN)\d{6}$/.test(invoiceNumber)
        : /^F-\d{4}-\d{1,8}$/.test(invoiceNumber)
      if (!valid) {
        this.showError(this.proofMode
          ? 'Saisissez #FA ou #IN suivi de six chiffres.'
          : 'Le numéro de facture doit avoir le format F-AAAA-NNNNN (année puis 1 à 8 chiffres).')
        return
      }
      try {
        const invoiceData = await apiClient.submitInvoiceLookupWebhook({
          invoiceNumber,
          email: this.email,
        })

        console.log('Lookup response:', invoiceData)

        this.$router.push({
          name: 'InvoiceDetails',
          query: {
            invoiceNumber,
            email: this.email,
            webhookResponse: JSON.stringify(invoiceData),
          },
        })
      } catch (error) {
        console.error('Error details:', error.response || error)
        if (error.response) {
          const status = error.response.status
          if (status === 404) {
            this.showError('Référence facture incorrecte.')
            return
          }
          if (status === 400) {
            const msg = error.response.data?.error?.message || 'Email incorrect.'
            this.showError(msg)
            return
          }
          if (status === 429) {
            this.showError('Trop de tentatives, merci de réessayer dans quelques instants.')
            return
          }
        }
        this.showError('Une erreur est survenue lors de la recherche de votre facture.')
      }
    },
  },
  computed: {
    proofMode() {
      return import.meta.env.DEV && import.meta.env.MODE === 'prestashop-proof'
    },
    showAccessForm() {
      return this.$route?.query?.reason === 'session_expired'
    },
  },
  // M-1 — Vue 3 Options API lifecycle hook (beforeDestroy = Vue 2 équivalent).
  // Empêche un state update (this.toast = null) sur instance déjà unmountée
  // si l'utilisateur navigue pendant qu'un timer est en vol.
  beforeUnmount() {
    if (this.toastTimer) clearTimeout(this.toastTimer)
  },
}
</script>

<style scoped>
.lookup-page { display: grid; align-content: center; }
.lookup-card form { display: grid; gap: 1.1rem; }
.lookup-arrow::after { content: "→"; }
.photo-credit { width: min(100%, 72rem); margin: .55rem auto 0; color: #675444; font-size: .75rem; }
.photo-credit a { text-decoration: underline; }
.lookup-layout {
  width: min(100%, 72rem); margin: auto; display: grid;
  grid-template-columns: 1fr 1fr; overflow: hidden;
  border: 1px solid #ecd6c0; border-radius: 1.5rem; background: #fffefa;
}
.lookup-photo { position: relative; min-height: 38rem; overflow: hidden; background: #ffe3bf; }
.lookup-photo img { width: 100%; height: 100%; position: absolute; object-fit: cover; object-position: center 65%; }
.lookup-photo p {
  position: relative; margin: 0; padding: clamp(2rem, 4vw, 4rem);
  font: 500 clamp(2.7rem, 5vw, 5rem)/.92 var(--claim-display);
  letter-spacing: -.055em; color: var(--claim-ink);
}
.lookup-photo em { font-family: Georgia, serif; font-weight: 400; }
.lookup-card { padding: clamp(2rem, 4.4vw, 4.6rem); align-self: center; }
.lookup-card h1 { margin-bottom: 1.7rem; }
.lookup-card .sav-primary { display: flex; justify-content: space-between; align-items: center; }
.lookup-hint { color: #655449; margin: .2rem 0 .5rem; font-size: .94rem; }
@media (prefers-reduced-motion: no-preference) {
  .lookup-photo img { animation: develop .9s ease-out both; }
  @keyframes develop { from { filter: saturate(.45); transform: scale(1.025); } }
}
@media (max-width: 740px) {
  .lookup-layout { grid-template-columns: 1fr; border-radius: 1rem; }
  .lookup-photo { min-height: 8.5rem; }
  .lookup-photo img { object-position: center 58%; }
  .lookup-photo p { font-size: 2rem; padding: .65rem .9rem; margin: 1rem; width: fit-content; background: #fff4e6; border-radius: .35rem; }
  .lookup-card { padding: 1.4rem; }
}
/* H-10 W95 — Toast inline non-bloquant. Pattern dupliqué (conforme AC #2.6 / DN-3). */
.toast {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.5rem;
  padding: 0.75rem 1rem;
  border-radius: 0.5rem;
  margin-bottom: 1rem;
  font-size: 0.95rem;
  font-weight: 500;
}
.toast-error {
  background: #fde8e8;
  color: #932323;
  border: 1px solid #f5c6c6;
}
.toast-success {
  background: #e8f5e9;
  color: #2e7d32;
  border: 1px solid #c8e6c9;
}
.toast-dismiss {
  background: none;
  border: none;
  cursor: pointer;
  font-size: 1.2rem;
  line-height: 1;
  padding: 0 0.25rem;
  color: inherit;
  min-width: 2rem;
  min-height: 2rem;
  flex-shrink: 0;
}
.toast-dismiss:hover {
  opacity: 1;
}
</style>
