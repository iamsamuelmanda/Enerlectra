import { useEffect, useState } from "react";
import { BrowserRouter } from "react-router-dom";
import { Toaster } from "react-hot-toast";
import Router from "@/routes/router";
import { GMP_QUOTA_EVENT } from "@/lib/google-maps";

export default function App() {
  const [mapsQuotaExceeded, setMapsQuotaExceeded] = useState(false);

  useEffect(() => {
    const handleQuotaExceeded = () => setMapsQuotaExceeded(true);
    window.addEventListener(GMP_QUOTA_EVENT, handleQuotaExceeded);
    return () => window.removeEventListener(GMP_QUOTA_EVENT, handleQuotaExceeded);
  }, []);

  return (
    <BrowserRouter>
      <div className="min-h-screen">
        {mapsQuotaExceeded && (
          <div
            role="status"
            className="bg-amber-50 border-b border-amber-200 text-amber-900 px-4 py-2.5 text-xs md:text-sm text-center sticky top-0 z-50 shadow-sm"
          >
            <span>Map search is temporarily unavailable. You can still paste a pin, use your location, or open directions in Google Maps.</span>
          </div>
        )}
        <main><Router /></main>
        <Toaster position="top-right" toastOptions={{ duration: 5000 }} />
      </div>
    </BrowserRouter>
  );
}
