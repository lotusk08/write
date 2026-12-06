import { ref } from "vue";

// One notice at a time, shown outside the menu so nothing in it jumps.
export type Toast = { message: string; kind: "info" | "error"; href?: string } | null;

const TOAST_MS = 7000;
const toast = ref<Toast>(null);
let timer: number | undefined;

const dismissToast = () => {
  window.clearTimeout(timer);
  toast.value = null;
};

const showToast = (message: string, kind: "info" | "error" = "info", href?: string) => {
  window.clearTimeout(timer);
  toast.value = { message, kind, href };
  timer = window.setTimeout(dismissToast, TOAST_MS);
};

export function useToast() {
  return { toast, showToast, dismissToast };
}
