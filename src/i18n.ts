/**
 * Idioma de la interfaz. El texto en inglés es la clave; `locales/es.ts` tiene
 * la traducción y TypeScript no compila si falta una.
 */
import { es } from "./locales/es";

export type MessageKey = keyof typeof es;

let spanish = false;

/** Código de idioma de Obsidian. Lo que no es español se muestra en inglés. */
export function setLanguage(code: string): void {
  spanish = /^es\b/i.test(code);
}

/** Idioma para dar formato a números y fechas. */
export function locale(): string {
  return spanish ? "es" : "en";
}

/** Texto en el idioma actual. `{0}`, `{1}`… se reemplazan por `args`. */
export function t(key: MessageKey, ...args: Array<string | number>): string {
  const text: string = spanish ? es[key] : key;
  return text.replace(/\{(\d+)\}/g, (match, i: string) => String(args[Number(i)] ?? match));
}
