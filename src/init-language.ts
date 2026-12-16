import { getLanguage } from "obsidian";
import { setLanguage } from "./i18n";

// `main.ts` lo importa primero: hay textos que se arman al cargar cada módulo.
setLanguage(getLanguage());
