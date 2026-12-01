export * from "./CoachIcons";

// §五十六 wave 2: Progress + Settings shell glyphs redrawn on the canonical
// TrainerIconBase grammar. The old-grammar CoachIcons versions were dead
// after the migration, so these are the only exports under these names.
export { CoachNavIcon, HistoryIcon, LearningNavIcon, RemoteIcon } from "./navigation/coreNav";
export { SettingsIcon } from "./navigation/settingsNav";
