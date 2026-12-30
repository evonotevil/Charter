import { parseDay, type Day } from "./day";
import { contactsOf, type Party } from "./models";

export interface FilingConfirmation {
  contactedOn?: Day;
  contactID?: string;
}

/** 在提交时核对当前经办方。旧档案可只有经办方，显式选过的联系人失效时不能退回主联系人。 */
export function resolveFilingConfirmation(
  parties: readonly Party[], partyID: string, today: Day, { contactedOn = today, contactID }: FilingConfirmation,
) {
  if (typeof contactedOn !== "string" || parseDay(contactedOn) !== contactedOn || contactedOn > today) {
    return { kind: "invalid", reason: "date" } as const;
  }
  const invalid = { kind: "invalid", reason: "contact" } as const;
  const matches = parties.filter(p => p.id === partyID);
  if (matches.length !== 1) return invalid;
  const contacts = contactsOf(matches[0]);
  if (!Array.isArray(contacts)) return invalid;
  if (contactID === undefined && !contacts.length) return { kind: "ready", contactedOn, contactID: undefined } as const;
  const id = contactID === undefined ? contacts[0]?.id : contactID;
  if (typeof id !== "string" || !id.trim() || contacts.filter(c => c?.id === id).length !== 1) return invalid;
  for (const other of parties) {
    if (other.id === partyID) continue;
    const list = contactsOf(other);
    if (Array.isArray(list) && list.some(c => c?.id === id)) return invalid;
  }
  return { kind: "ready", contactedOn, contactID: id } as const;
}
