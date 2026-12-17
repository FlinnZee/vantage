import type { EntityType } from "../engine/types";

/** Normalise a value the same way the backend does before building an id. */
export function normValue(type: EntityType, value: string): string {
  const v = value.trim();
  switch (type) {
    case "email":
    case "domain":
    case "username":
    case "discord":
      return v.toLowerCase();
    case "phone":
      return v.replace(/[^\d+]/g, "");
    default:
      return v.toLowerCase().replace(/\s+/g, " ");
  }
}

export function entityId(type: EntityType, value: string): string {
  return `${type}:${normValue(type, value)}`;
}

export function edgeId(source: string, target: string): string {
  return `${source}>${target}`;
}

let counter = 0;
/** Short local id for notes, images, activity rows and cases. */
export function localId(prefix: string): string {
  counter = (counter + 1) % 1e6;
  return `${prefix}_${Date.now().toString(36)}${counter.toString(36)}${Math.random().toString(36).slice(2, 6)}`;
}
