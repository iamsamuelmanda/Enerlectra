import { StrictMode } from "react";
import { Analytics } from "@vercel/analytics/react";
import { withoutDetails } from "./lib/analytics-address";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import App from "./App";
import "./index.css";

// Tier 1 Google Maps Platform quota & auth listener (module root before React render).
(window as unknown as { gm_authFailure?: () => void }).gm_authFailure = () => {
  window.dispatchEvent(new CustomEvent('gmp-quota-exceeded'));
};
const queryClient = new QueryClient();

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <App />
      {!/^\/(quote-review|customer-update)\/?$/i.test(window.location.pathname) && <Analytics beforeSend={withoutDetails} />}
    </QueryClientProvider>
  </StrictMode>
);
