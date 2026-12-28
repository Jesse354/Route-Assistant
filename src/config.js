// Field-test account bypass.
//
// TEST_RUN_ACCOUNT_BYPASS is the single switch for the upcoming field test.
// true  — open a local Field Test session with no login, password, or Client Admin setup.
// false — restore the full Sign In / Create Account / lock / Client Admin flow.
//
// The account registry, encryption, PIN lock, auto-lock, and per-client isolation
// stay in the codebase either way. Flip this flag to false and reload to re-enable them.
//
// Automated tests may set globalThis.__RA_ACCOUNT_BYPASS__ to true or false to
// exercise both modes without editing this file.

export const TEST_RUN_ACCOUNT_BYPASS = true;

export const LOCAL_TEST_CLIENT_NAME = 'Field Test';
export const LOCAL_TEST_PROFILE_ID = 'p_local_test_session';
export const LOCAL_TEST_SESSION_KEY = 'ra_local_test_session_v1';
export const LOCAL_TEST_WRAP_KEY = 'ra_local_test_wrap_v1';
export const DEVICE_SESSION_KEY = 'ra_device_session_v1';
export const DEVICE_PREFS_KEY = 'ra_device_prefs_v1';
export const LAST_PROFILE_KEY = 'ra_last_profile_id_v1';

export function isAccountBypassEnabled() {
  try {
    if (typeof globalThis !== 'undefined' && typeof globalThis.__RA_ACCOUNT_BYPASS__ === 'boolean') {
      return globalThis.__RA_ACCOUNT_BYPASS__;
    }
  } catch (_) {}
  return TEST_RUN_ACCOUNT_BYPASS === true;
}
