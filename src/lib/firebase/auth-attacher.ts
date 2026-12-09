import { createMiddleware } from "@tanstack/react-start";
import { auth } from "./client";

export const attachFirebaseAuth = createMiddleware({ type: "function" }).client(
  async ({ next }) => {
    let token: string | undefined;
    try {
      await auth.authStateReady();
      if (auth.currentUser) {
        token = await auth.currentUser.getIdToken();
      }
    } catch {
      token = undefined;
    }
    return next({
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    });
  },
);
