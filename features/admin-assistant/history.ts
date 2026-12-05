// Client-safe helpers for the admin assistant's sessionStorage history.

export const ADMIN_ASSISTANT_STORAGE_KEY = "pasabuy-admin-assistant";
/** Window event so a mounted panel drops its in-memory copy too. */
export const ADMIN_ASSISTANT_CLEARED_EVENT = "pasabuy:admin-assistant-cleared";

/** Removes the stored chat (it can hold customer emails) and tells a mounted panel. Never throws. */
export function clearAdminAssistantHistory(): void {
  try {
    sessionStorage.removeItem(ADMIN_ASSISTANT_STORAGE_KEY);
  } catch {
    // storage unavailable
  }
  try {
    window.dispatchEvent(new Event(ADMIN_ASSISTANT_CLEARED_EVENT));
  } catch {
    // no window
  }
}
