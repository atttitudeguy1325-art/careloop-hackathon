self.addEventListener("install", (event) => {
  event.waitUntil(self.skipWaiting());
});

self.addEventListener("activate", (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener("push", (event) => {
  console.info("[CareLoop push] Push event received.");
  let payload = {};
  try {
    payload = event.data ? event.data.json() : {};
  } catch {
    console.warn("[CareLoop push] Payload was not valid JSON; showing a fallback notification.");
  }
  if (!payload || typeof payload !== "object") payload = {};

  event.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((clients) => {
      const visibleClient = clients.find((client) => (
        new URL(client.url).origin === self.location.origin && client.visibilityState === "visible"
      ));
      if (visibleClient && payload.medicationId) {
        visibleClient.postMessage({ type: "CARELOOP_MEDICATION_PUSH", payload });
        return;
      }
      return self.registration.showNotification(payload.title || "Medication reminder", {
        body: payload.body || "A scheduled medicine reminder is due. Open CareLoop to review your care plan.",
        icon: "/careloop-icon-192.png",
        badge: "/careloop-icon-192.png",
        tag: payload.tag || "careloop-medication-reminder",
        actions: Array.isArray(payload.actions) ? payload.actions.slice(0, 2) : [],
        data: {
          url: payload.url || "/",
          actionToken: payload.actionToken || "",
          medicationId: payload.medicationId || ""
        }
      }).then(() => {
        console.info("[CareLoop push] Notification displayed.");
      }).catch((error) => {
        console.error("[CareLoop push] Could not display notification.", error?.name || "Error");
        throw error;
      });
    })
  );
});

self.addEventListener("notificationclick", (event) => {
  const action = event.action;
  const data = event.notification.data || {};
  event.notification.close();
  const targetUrl = new URL(data.url || "/", self.location.origin).href;
  event.waitUntil((async () => {
    let actionSucceeded = true;
    if (["taken", "snooze"].includes(action) && data.actionToken) {
      const response = await fetch("/api/push/action", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token: data.actionToken, action })
      });
      if (!response.ok) {
        actionSucceeded = false;
        console.error("[CareLoop push] Notification action was rejected.", response.status);
      }
    }
    if (action === "snooze" && actionSucceeded) return;
    const clients = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    const appClient = clients.find((client) => new URL(client.url).origin === self.location.origin);
    if (appClient) {
      await appClient.navigate(targetUrl);
      return appClient.focus();
    }
    return self.clients.openWindow(targetUrl);
  })().catch((error) => {
    console.error("[CareLoop push] Could not process notification click.", error?.name || "Error");
  }));
});
