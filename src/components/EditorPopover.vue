<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from "vue";
import type { PostMeta } from "../../shared/types.ts";
import type { PinWritten } from "../lib/home.ts";
import type { Settings } from "../lib/settings.ts";
import { PHONE_QUERY, useMediaQuery } from "../lib/viewport.ts";
import Icon from "./Icon.vue";
import UnlockDrawer from "./UnlockDrawer.vue";
import { useSignIn } from "./useSignIn.ts";
import type { IconName } from "./icons.ts";
import ExportPanel from "./panels/ExportPanel.vue";
import PostPanel from "./panels/PostPanel.vue";
import Section from "./panels/Section.vue";
import SharePanel from "./panels/SharePanel.vue";
import SiteFiles from "./SiteFiles.vue";
import SiteVideos from "./SiteVideos.vue";
import ViewToggles from "./ViewToggles.vue";
import type { DoneAction, ExportFormat, ShareState } from "./types.ts";

const props = withDefaults(
  defineProps<{
    open: boolean;
    anchor: HTMLElement | null;
    region: HTMLElement | null;
    meta: PostMeta;
    slug: string;
    settings: Settings;
    dark: boolean;
    share: ShareState;
    exporting: boolean;
    done?: DoneAction | null;
    escapeCloses?: boolean;
  }>(),
  { done: null, escapeCloses: true },
);

const emit = defineEmits<{
  close: [];
  meta: [patch: Partial<PostMeta>];
  slug: [slug: string];
  settings: [patch: Partial<Settings>];
  shareName: [name: string];
  share: [];
  shareCopy: [];
  shareDisable: [];
  publish: [];
  site: [path: string];
  pinned: [written: PinWritten[]];
  mindmap: [];
  export: [formats: ExportFormat[]];
}>();

const panel = ref<HTMLDivElement | null>(null);
const frame = ref<DOMRect | null>(null);
const from = ref<DOMRect | null>(null);
const dock = ref<DOMRect | null>(null);
const GAP = 8;
const chosen = ref<ExportFormat[]>([]);
const sheet = useMediaQuery(PHONE_QUERY);
// Features that need the blog look locked until this tab is unlocked; a click
// opens the unlock section and carries on afterwards. Copying the link of a
// draft already shared needs nothing.
const { asking, requestUnlock } = useSignIn();
const shareLocked = computed(() => asking.value && !props.share.sharing);

const DONE_TEXT: Record<DoneAction, string> = {
  share: "Share link copied",
  link: "Share link copied",
  export: "Exported",
  copy: "Markdown copied",
};

const icon = (action: DoneAction, name: IconName): IconName => (props.done === action ? "check" : name);
const label = (action: DoneAction, text: string, result: string) => (props.done === action ? result : text);

// Desktop, focus mode: the menu grows out of its button's corner, right and
// bottom edges on the button's, keeping its even gaps to the window. Desktop,
// with the editor bar: it stands just above the bar, right edges aligned, so
// the bar's tools stay in sight. Phone: a sheet along the bottom.
const position = computed(() => {
  const box = frame.value;
  if (!box) {
    return {};
  }
  const inset = sheet.value ? 10 : 16;
  if (sheet.value) {
    return {
      left: `${box.left + inset}px`,
      right: `${window.innerWidth - box.right + inset}px`,
      bottom: `${window.innerHeight - box.bottom + inset}px`,
      maxHeight: `${Math.max(200, box.height - inset * 2)}px`,
    };
  }
  const button = from.value;
  const right = button ? window.innerWidth - button.right : window.innerWidth - box.right + inset;
  const bar = dock.value;
  const bottom = bar
    ? window.innerHeight - bar.top + GAP
    : button
      ? window.innerHeight - button.bottom
      : window.innerHeight - box.bottom + inset;
  return {
    right: `${Math.max(inset, right)}px`,
    bottom: `${bottom}px`,
    maxHeight: `${Math.max(240, window.innerHeight - bottom - box.top - inset)}px`,
  };
});

const dismiss = () => {
  const inside = Boolean(panel.value?.contains(document.activeElement));
  emit("close");
  if (inside) {
    window.requestAnimationFrame(() => props.anchor?.focus({ preventScroll: true }));
  }
};

const measure = () => {
  frame.value = props.region?.getBoundingClientRect() ?? null;
  from.value = props.anchor?.getBoundingClientRect() ?? null;
  dock.value = props.anchor?.closest(".card-dock")?.getBoundingClientRect() ?? null;
};
const onKey = (event: KeyboardEvent) => {
  if (event.key === "Escape" && props.escapeCloses) {
    dismiss();
  }
};
const onDown = (event: PointerEvent) => {
  const target = event.target as Element;
  if (panel.value?.contains(target) || props.anchor?.contains(target) || target.closest?.(".file-list")) {
    return;
  }
  emit("close");
};

let observer: ResizeObserver | null = null;
const stop = () => {
  observer?.disconnect();
  observer = null;
  window.removeEventListener("resize", measure);
  window.visualViewport?.removeEventListener("resize", measure);
  window.visualViewport?.removeEventListener("scroll", measure);
  document.removeEventListener("keydown", onKey);
  document.removeEventListener("pointerdown", onDown);
};

watch(
  () => [props.open, props.region] as const,
  ([open, region]) => {
    stop();
    if (!open || !region) {
      // Closing keeps the last place, so the menu slides out from where it was.
      if (!region) {
        frame.value = null;
      }
      return;
    }
    measure();
    observer = new ResizeObserver(measure);
    observer.observe(region);
    window.addEventListener("resize", measure);
    window.visualViewport?.addEventListener("resize", measure);
    window.visualViewport?.addEventListener("scroll", measure);
    document.addEventListener("keydown", onKey);
    document.addEventListener("pointerdown", onDown);
  },
  { immediate: true },
);
onBeforeUnmount(stop);
</script>

<template>
  <Teleport to="body">
    <Transition :name="sheet ? 'sheet' : 'popover'">
    <div
      v-if="open && frame"
      ref="panel"
      :class="['popover', { 'is-sheet': sheet }]"
      role="dialog"
      aria-label="Editor menu"
      :style="position"
    >
      <header v-if="sheet" class="popover-head">
        <button type="button" class="btn icon ghost" title="Close" aria-label="Close menu" @click="dismiss">
          <Icon name="close" />
        </button>
      </header>

      <div class="popover-body">
        <PostPanel :meta="meta" :slug="slug" @change="(patch) => emit('meta', patch)" @slug="(value) => emit('slug', value)" />
        <Section>
          <ExportPanel :chosen="chosen" :exporting="exporting" @change="(next) => (chosen = next)" />
        </Section>
        <Section v-if="share.sharing" id="menu-share">
          <SharePanel
            :state="share"
            :copied="done === 'link'"
            @name="(name) => emit('shareName', name)"
            @copy="emit('shareCopy')"
            @disable="emit('shareDisable')"
          />
        </Section>
      </div>

      <footer class="popover-foot">
        <div class="foot-actions">
          <button
            type="button"
            :class="['btn primary', { 'is-locked': asking }]"
            :title="asking ? 'Unlock first to publish' : 'Review, then publish to the blog'"
            @click="asking ? requestUnlock({ reason: 'publish', then: () => emit('publish') }) : emit('publish')"
          >
            <Icon :name="asking ? 'lock' : 'upload'" />
            Publish
          </button>
          <button
            type="button"
            :class="['btn', { 'is-active': share.sharing, 'is-done': done === 'share', 'is-locked': shareLocked }]"
            :disabled="share.busy"
            :title="shareLocked ? 'Unlock first to share this draft' : share.sharing ? 'Copy the share link' : 'Share this draft to edit it together, and copy the link'"
            @click="shareLocked ? requestUnlock({ reason: 'share this draft', then: () => emit('share') }) : emit('share')"
          >
            <Icon :name="shareLocked ? 'lock' : icon('share', 'people')" />
            {{ share.busy ? "Sharing…" : label("share", "Share", "Copied") }}
          </button>
          <button
            type="button"
            :class="['btn', { 'is-done': done === 'export' }]"
            :disabled="exporting || chosen.length === 0"
            :title="chosen.length === 0 ? 'Tick a format above first' : `Export ${chosen.length} format${chosen.length === 1 ? '' : 's'}`"
            @click="emit('export', chosen)"
          >
            <Icon :name="icon('export', 'download')" />
            {{ exporting ? "Exporting…" : label("export", "Export", "Exported") }}
          </button>
          <button
            type="button"
            :class="['btn', { 'is-done': done === 'copy' }]"
            :disabled="exporting"
            title="Copy the Markdown to the clipboard — ⌘⇧C"
            @click="emit('export', ['copy'])"
          >
            <Icon :name="icon('copy', 'copy')" />
            {{ label("copy", "Copy", "Copied") }}
          </button>
          <button type="button" class="btn" title="View it in the mindmap — think.stevehoang.com" @click="emit('mindmap')">
            <Icon name="mindmap" />
            View
          </button>
        </div>
        <div class="foot-tools">
          <SiteFiles @open="(path) => emit('site', path)" @pinned="(written) => emit('pinned', written)" />
          <SiteVideos />
          <template v-if="settings.focusMode">
            <span class="tool-sep" />
            <ViewToggles :settings="settings" :dark="dark" @settings="(patch) => emit('settings', patch)" />
          </template>
        </div>
        <UnlockDrawer />
        <span class="sr-only" role="status">{{ done ? DONE_TEXT[done] : "" }}</span>
      </footer>
    </div>
    </Transition>
  </Teleport>
</template>
