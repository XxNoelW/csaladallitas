// Written by deploy.sh when the API is live. An empty apiBase means the
// frontend still loads (calendar, copy, galaxy) and account/booking actions
// show "Hamarosan elérhető" until the Worker is deployed.
window.APP_CONFIG = { apiBase: "", year: 2026 };
