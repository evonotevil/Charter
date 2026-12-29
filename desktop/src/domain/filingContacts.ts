import { obligationDone, obligationStatus, type Obligation } from "./engine";
import { isHandedOff, type Party } from "./models";

export interface FilingContactGroup {
  party: Party;
  obligations: Obligation[];
  purpose: "handoff" | "followUp";
}

/** 按请求顺序分组。交办与催办分别起草，即使经办方相同。 */
export function groupFilingContacts(
  context: { readonly openObligations: readonly Obligation[]; responsibleParty(o: Obligation): Party | undefined },
  keys: readonly string[],
) {
  const open = new Map(context.openObligations.map(o => [o.key, o]));
  const groups = new Map<string, FilingContactGroup>();
  const excluded: { key: string; reason: "notOpen" | "unassigned" }[] = [];
  for (const key of new Set(keys)) {
    const o = open.get(key);
    if (!o || obligationDone(o)) {
      excluded.push({ key, reason: "notOpen" });
      continue;
    }
    const party = context.responsibleParty(o);
    if (!party?.id) {
      excluded.push({ key, reason: "unassigned" });
      continue;
    }
    const purpose = isHandedOff(obligationStatus(o)) ? "followUp" : "handoff";
    const id = `${purpose}:${party.id}`;
    const group = groups.get(id);
    if (group) group.obligations.push(o);
    else groups.set(id, { party, obligations: [o], purpose });
  }
  for (const group of groups.values()) {
    group.obligations.sort((a, b) => {
      if (a.due !== b.due) return a.due < b.due ? -1 : 1;
      return a.key === b.key ? 0 : a.key < b.key ? -1 : 1;
    });
  }
  return { groups: [...groups.values()], excluded };
}
