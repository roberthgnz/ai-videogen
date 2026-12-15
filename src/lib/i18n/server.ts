import fs from "node:fs";
import path from "node:path";
import { storageRoot } from "../storage";
import { runtimeRevision } from "../runtime-config";
import { languagePreference, resolveLocale, type LanguagePreference } from "./locale";

const systemLocale = process.env.VIDEOGEN_SYSTEM_LANGUAGE ?? new Intl.DateTimeFormat().resolvedOptions().locale;
const state = globalThis as typeof globalThis & { videoGenLanguagePreference?: LanguagePreference; videoGenLanguageRevision?: number };

export function getLocale() {
  // The settings file lives in storage, so a new storage folder means reading the language again.
  if (state.videoGenLanguagePreference === undefined || state.videoGenLanguageRevision !== runtimeRevision()) {
    state.videoGenLanguageRevision = runtimeRevision();
    try {
      const settings = JSON.parse(fs.readFileSync(path.join(storageRoot(), "settings.json"), "utf8"));
      state.videoGenLanguagePreference = languagePreference(settings?.language);
    } catch {
      state.videoGenLanguagePreference = "system";
    }
  }
  return resolveLocale(state.videoGenLanguagePreference, systemLocale);
}

export function setLanguagePreference(preference: LanguagePreference) {
  state.videoGenLanguagePreference = preference;
  state.videoGenLanguageRevision = runtimeRevision();
}
