// ---------------------------------------------------------------------------
// The e-records disclosure a customer accepts before signing electronically
// (15 USC 7001(c)(1); 49 CFR 390.32(b)-(d) makes proof of it a condition of a
// valid e-signed Part 375 record). plans/in-progress/esign.md E11.
//
// DRAFT: counsel reviews this text (and the completion certificate) before the
// first prod tenant. Any wording change is a NEW version: an acceptance
// records the version and the SHA-256 of the exact text shown, so an old
// acceptance keeps pointing at the words it was given for.
//
// The customer accepts it only after opening an actual document in the portal
// (the server checks the `document.viewed` audit row): that is how consent
// "reasonably demonstrates" they can access the records (7001(c)(1)(C)(ii)).
// ---------------------------------------------------------------------------

import { createHash } from 'node:crypto'

export const DISCLOSURE_VERSION = 'esign-disclosure-v1'

export interface Disclosure {
  version: string
  text: string
  textSha256: string
}

/** The disclosure as shown for `company` (the tenant's name). */
export function disclosureFor(company: string): Disclosure {
  const c = company.trim() || 'your moving company'
  const text = [
    `DRAFT: wording pending counsel review.`,
    ``,
    `Consent to use electronic records and signatures`,
    ``,
    `${c} would like to give you documents about your move, such as the receipt for the consumer protection publications, your estimate and your bill of lading, electronically, and have you sign them electronically. Before you agree, please read the following.`,
    ``,
    `1. Scope. Your consent covers the documents ${c} asks you to sign through this portal for this move. It does not cover other moves.`,
    ``,
    `2. Paper copies. You have the right to get any of these documents on paper instead. Ask ${c} for a paper copy at any time, before or after signing; there is no fee for it.`,
    ``,
    `3. Withdrawing consent. You may withdraw your consent at any time by telling ${c}. Withdrawing does not affect documents you already signed electronically; after that, ${c} will give you documents on paper.`,
    ``,
    `4. Keeping your contact information current. The one-time codes for this portal go to the email address or phone number ${c} has on file for you. To change it, contact ${c}.`,
    ``,
    `5. What you need. A device with an up-to-date web browser and an internet connection, the ability to view PDF documents, and access to the email or phone the codes go to. To keep a copy, you need to be able to download or print a PDF. You have just opened a document in this portal, which shows you can.`,
    ``,
    `6. Your signature. When you adopt a signature and press Sign, you agree that it is your legally binding signature on that document, the same as signing on paper. Your signed copy stays available to download in this portal.`,
  ].join('\n')
  return {
    version: DISCLOSURE_VERSION,
    text,
    textSha256: createHash('sha256').update(text, 'utf8').digest('hex'),
  }
}
