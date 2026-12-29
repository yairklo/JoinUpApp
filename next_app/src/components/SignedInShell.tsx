"use client";

import dynamic from "next/dynamic";
import { useAuth } from "@clerk/nextjs";

const FloatingChatWindow = dynamic(() => import("@/components/FloatingChatWindow"), { ssr: false });
const NotificationAsker = dynamic(() => import("@/components/NotificationAsker"), { ssr: false });
const AgeGate = dynamic(() => import("@/components/AgeGate"), { ssr: false });

/**
 * App-wide overlays that only do something for a signed-in user (chat, push notifications, age
 * gate). Loaded on demand, so a guest opening a shared game link does not download them.
 */
export default function SignedInShell() {
  const { isSignedIn } = useAuth();
  if (!isSignedIn) return null;
  return (
    <>
      <FloatingChatWindow />
      <NotificationAsker />
      <AgeGate />
    </>
  );
}
