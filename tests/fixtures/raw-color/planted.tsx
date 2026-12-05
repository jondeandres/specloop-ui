// Fixture for the raw-colour scan test (task 012). This file intentionally uses a
// raw hex colour so the scanner proves it catches off-token values. It is NOT part
// of the app and lives under tests/fixtures/, so the scan over src/ never sees it.
export const Planted = () => <div style={{ color: "#ff0000" }}>off-token</div>;
