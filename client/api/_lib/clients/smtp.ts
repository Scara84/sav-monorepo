import { createTransport, type Transporter } from 'nodemailer'
import { logger } from '../logger'

/**
 * Comptes SMTP supportés (Story 5.7 AC #4a).
 *  - 'noreply' : compte historique (Story 1.5/5.8) — magic-links adhérents/opérateurs
 *                via `noreply@fruitstock.fr`. Lit les vars `SMTP_HOST/PORT/SECURE/USER/PASSWORD/FROM`.
 *  - 'sav'     : compte dédié emails SAV (Story 5.7) — `sav@fruitstock.eu`.
 *                Lit les vars `SMTP_SAV_HOST/PORT/SECURE/USER/PASSWORD/FROM`.
 *
 * Les 2 transporters sont cachés indépendamment (`createTransport` n'est appelé
 * qu'une fois par compte). Avantage : SPF/DKIM alignés sur le domaine émetteur,
 * séparation propre noreply ≠ opérationnel.
 */
export type SmtpAccount = 'noreply' | 'sav'

const cachedTransporters: Record<SmtpAccount, Transporter | null> = {
  noreply: null,
  sav: null,
}

export interface SmtpMailAttachment {
  filename: string
  content: Buffer
}

export interface SmtpMailInput {
  /** Un bon nominatif ne peut être remis qu’à son bénéficiaire. */
  requireOriginalRecipient?: boolean
  to: string
  subject: string
  html: string
  text?: string
  replyTo?: string
  /**
   * Sélecteur de compte SMTP. Défaut : 'noreply' (préserve le contrat
   * Story 1.5/5.8 — les call-sites magic-link n'ont pas besoin de migration).
   */
  account?: SmtpAccount
  /**
   * Story V1.10 AC#3 — pièces jointes (bon SAV PDF). Passé tel quel à
   * nodemailer (`{ filename, content }`). Si la clé est absente, aucun champ
   * `attachments` n'est posé sur le mail (rétrocompat stricte tous call-sites
   * pré-V1.10).
   */
  attachments?: SmtpMailAttachment[]
}

export interface SmtpSendResult {
  messageId: string
  accepted: string[]
  rejected: string[]
}

interface AccountEnvKeys {
  host: string
  port: string
  secure: string
  user: string
  password: string
}

const ACCOUNT_ENV: Record<SmtpAccount, AccountEnvKeys> = {
  noreply: {
    host: 'SMTP_HOST',
    port: 'SMTP_PORT',
    secure: 'SMTP_SECURE',
    user: 'SMTP_USER',
    password: 'SMTP_PASSWORD',
  },
  sav: {
    host: 'SMTP_SAV_HOST',
    port: 'SMTP_SAV_PORT',
    secure: 'SMTP_SAV_SECURE',
    user: 'SMTP_SAV_USER',
    password: 'SMTP_SAV_PASSWORD',
  },
}

const FROM_ENV: Record<SmtpAccount, string> = {
  noreply: 'SMTP_FROM',
  sav: 'SMTP_SAV_FROM',
}

function buildTransporter(account: SmtpAccount): Transporter {
  const keys = ACCOUNT_ENV[account]
  const host = process.env[keys.host]
  const portRaw = Number(process.env[keys.port] ?? '465')
  const port = Number.isFinite(portRaw) && portRaw > 0 ? portRaw : 465
  const secureEnv = (process.env[keys.secure] ?? 'true').toLowerCase()
  const user = process.env[keys.user]
  const pass = process.env[keys.password]
  if (!host) throw new Error(`${keys.host} manquant`)
  if (!user) throw new Error(`${keys.user} manquant`)
  if (!pass) throw new Error(`${keys.password} manquant`)
  return createTransport({
    host,
    port,
    secure: secureEnv === 'true' || secureEnv === '1',
    auth: { user, pass },
    connectionTimeout: 8000,
    greetingTimeout: 8000,
    socketTimeout: 8000,
  })
}

export function smtpTransporter(account: SmtpAccount = 'noreply'): Transporter {
  const cached = cachedTransporters[account]
  if (cached) return cached
  const t = buildTransporter(account)
  cachedTransporters[account] = t
  return t
}

export function __resetSmtpTransporterForTests(): void {
  cachedTransporters.noreply = null
  cachedTransporters.sav = null
}

/**
 * Mode test (période UAT avec vraies factures) : si `EMAIL_REDIRECT_ALL_TO`
 * est définie, TOUS les envois sortants sont redirigés vers cette adresse au
 * lieu du destinataire réel — point d'interception unique, les 4 call-sites
 * (magic-links, outbox, capture) passent par `sendMail`. Le sujet est préfixé
 * `[TEST→destinataire-réel]` pour garder la traçabilité, et chaque redirect
 * est loggé en warn (détection d'un flag oublié hors période de test).
 * Réversible en supprimant la variable d'env — aucun changement de code.
 */
function resolveRecipient(originalTo: string, subject: string): { to: string; subject: string } {
  const redirectTo = (process.env['EMAIL_REDIRECT_ALL_TO'] ?? '').trim()
  if (!redirectTo) return { to: originalTo, subject }
  logger.warn('smtp.test_redirect_active', {
    originalRecipient: originalTo,
    redirectedTo: redirectTo,
  })
  return { to: redirectTo, subject: `[TEST→${originalTo}] ${subject}` }
}

export async function sendMail(input: SmtpMailInput): Promise<SmtpSendResult> {
  const account: SmtpAccount = input.account ?? 'noreply'
  const fromKey = FROM_ENV[account]
  const from = process.env[fromKey]
  if (!from) throw new Error(`${fromKey} manquant`)
  const { to, subject } = resolveRecipient(input.to, input.subject)
  if (input.requireOriginalRecipient && to !== input.to) {
    throw new Error('SMTP_ORIGINAL_RECIPIENT_REQUIRED')
  }
  const mail: Parameters<Transporter['sendMail']>[0] = {
    from,
    to,
    subject,
    html: input.html,
  }
  if (input.text !== undefined) mail.text = input.text
  if (input.replyTo !== undefined) mail.replyTo = input.replyTo
  // Story V1.10 AC#3 — passthrough strict (pas de filtrage `[]`, pas de
  // tampering). Le champ n'est posé que si présent dans l'input → rétrocompat
  // SM-01..SM-07 préservée (mail.attachments reste undefined sans opt-in).
  if (input.attachments !== undefined) mail.attachments = input.attachments
  const info = await smtpTransporter(account).sendMail(mail)
  return {
    messageId: info.messageId,
    accepted: (info.accepted ?? []).map(String),
    rejected: (info.rejected ?? []).map(String),
  }
}
