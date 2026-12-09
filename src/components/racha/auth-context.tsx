import { createContext, useContext } from "react";
import type { User } from "firebase/auth";

export const AuthContext = createContext<{ user: User | null; ready: boolean }>({
  user: null,
  ready: false,
});

export const useRachaAuth = () => useContext(AuthContext);
