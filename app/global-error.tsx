"use client";

import { useEffect } from "react";

/** Replaces the root layout on a fatal error, so it brings its own html/body. */
export default function GlobalError({
  error,
  retry,
}: {
  error: unknown;
  retry: () => void;
}) {
  useEffect(() => {
    console.error(error);
  }, [error]);

  return (
    <html lang="en">
      <body
        style={{
          margin: 0,
          minHeight: "100dvh",
          display: "flex",
          flexDirection: "column",
          alignItems: "center",
          justifyContent: "center",
          gap: 12,
          fontFamily: "system-ui, sans-serif",
          background: "#fff",
          color: "#000",
          textAlign: "center",
          padding: 16,
        }}
      >
        <h1 style={{ fontSize: 20, margin: 0 }}>Something went wrong</h1>
        <p style={{ margin: 0, color: "#5c5c5c" }}>
          We could not load the page. Please try again.
        </p>
        <button
          type="button"
          onClick={() => retry()}
          style={{
            background: "#7F534B",
            color: "#fff",
            border: 0,
            borderRadius: 6,
            padding: "10px 16px",
            cursor: "pointer",
            fontSize: 14,
          }}
        >
          Try again
        </button>
      </body>
    </html>
  );
}
