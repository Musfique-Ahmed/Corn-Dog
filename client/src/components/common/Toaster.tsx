import React, { createContext, useCallback, useContext, useState } from 'react';

interface Toast {
  id: number;
  type: 'success' | 'error' | 'info';
  message: string;
}

interface ToastContextShape {
  push: (message: string, type?: Toast['type']) => void;
}

const ToastContext = createContext<ToastContextShape>({ push: () => {} });

export function useToast() {
  return useContext(ToastContext);
}

let counter = 0;

export function ToastProvider({ children }: { children: React.ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);

  const push = useCallback((message: string, type: Toast['type'] = 'info') => {
    counter++;
    const id = counter;
    setToasts((curr) => [...curr, { id, message, type }]);
    setTimeout(() => {
      setToasts((curr) => curr.filter((t) => t.id !== id));
    }, 4500);
  }, []);

  return (
    <ToastContext.Provider value={{ push }}>
      {children}
      {/* Phase M.G.10 — the live region. `aria-live="polite"` lets screen
          readers announce new toasts without interrupting the user's
          current focus; `role="region"` + a label gives the list a name
          so the announcement has context ("Notification: …" not just
          "…" in isolation). */}
      <div
        className="toasts"
        role="region"
        aria-live="polite"
        aria-label="Notifications"
      >
        {toasts.map((t) => (
          <div key={t.id} className={`toast ${t.type}`}>
            {t.message}
          </div>
        ))}
      </div>
    </ToastContext.Provider>
  );
}

export function Toaster() {
  // placeholder if you want a separate toaster; the provider renders the DOM.
  return null;
}
