import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * True for a database id. The built-in markdown posts have only a slug, and
 * sending a slug to a uuid column makes the API answer 400.
 */
export function isUuid(value: string | null | undefined): value is string {
  return !!value && UUID_RE.test(value);
}

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}
