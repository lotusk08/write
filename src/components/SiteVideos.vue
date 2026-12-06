<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref } from "vue";
import type { MediaVideo } from "../../shared/media.ts";
import { videoKeysIn } from "../../shared/media.ts";
import { embedExtra, embedTag, videoFields } from "../editor/blog.ts";
import { deleteMediaVideos, fetchMediaVideos, PasswordRejected } from "../lib/api.ts";
import { draftStore } from "../lib/db.ts";
import { draftLabel } from "../lib/draft.ts";
import { slugFromPath } from "../lib/paths.ts";
import { megabytes } from "../lib/text.ts";
import { makePoster } from "../lib/video.ts";
import Icon from "./Icon.vue";
import SignIn from "./SignIn.vue";
import { useFloatingMenu } from "./useFloatingMenu.ts";
import { useSignIn } from "./useSignIn.ts";
import { useToast } from "./useToast.ts";

const FRESH_MS = 24 * 60 * 60 * 1000;
const BATCH = 50;

const open = ref(false);
const anchor = ref<HTMLElement | null>(null);
const list = ref<HTMLElement | null>(null);
const videos = ref<MediaVideo[] | null>(null);
const local = ref<Map<string, string[]> | null>(new Map());
const problem = ref("");
const { showToast } = useToast();
const busy = ref(false);
const copied = ref("");
const making = ref("");
const reading = ref(0);
const made = ref("");
let stopMaking: AbortController | null = null;
const posterProblems = ref<Record<string, string>>({});
const { password, asking, signIn, signedIn, forget, requestUnlock } = useSignIn();

useFloatingMenu(open, anchor, list);

const day = (time: number) => new Date(time).toISOString().slice(0, 10);
const nameOf = (key: string) => key.replace(/^video\//, "").replace(/-[0-9a-f]{12}\.\w+$/, "");
const usesOf = (video: MediaVideo) => [...video.used.map(slugFromPath), ...(local.value?.get(video.key) ?? []).map((title) => `${title} (on this device)`)];
const unused = (video: MediaVideo) => local.value !== null && usesOf(video).length === 0;
const fresh = (video: MediaVideo) => Date.now() - video.uploaded < FRESH_MS;
const sweepable = computed(() => (videos.value ?? []).filter((video) => unused(video) && !fresh(video)));
const total = computed(() => (videos.value ?? []).reduce((sum, video) => sum + video.size, 0));

async function localUses(): Promise<Map<string, string[]>> {
  const uses = new Map<string, string[]>();
  for (const draft of await draftStore.all()) {
    for (const key of videoKeysIn(JSON.stringify(draft.doc))) {
      uses.set(key, [...(uses.get(key) ?? []), draftLabel(draft)]);
    }
  }
  return uses;
}

const load = async () => {
  problem.value = "";
  videos.value = null;
  if (asking.value && !password.value) {
    return;
  }
  try {
    await signIn();
    const [found, uses] = await Promise.all([fetchMediaVideos(), localUses().catch(() => null)]);
    local.value = uses;
    videos.value = found;
  } catch (cause) {
    if (cause instanceof PasswordRejected) {
      forget();
    }
    problem.value = cause instanceof Error ? cause.message : "Could not read the videos.";
  }
};

const toggle = () => {
  if (!open.value && asking.value) {
    requestUnlock({ reason: "see the uploaded videos", then: toggle });
    return;
  }
  open.value = !open.value;
  if (open.value) {
    void load();
  }
};

const remove = async (chosen: MediaVideo[]) => {
  const size = megabytes(chosen.reduce((sum, video) => sum + video.size, 0));
  const what = chosen.length === 1 ? nameOf(chosen[0].key) : `${chosen.length} videos`;
  if (!window.confirm(`Delete ${what} (${size}) from the media bucket? This cannot be undone.`)) {
    return;
  }
  busy.value = true;
  try {
    const deleted: string[] = [];
    const kept: { key: string; used: string[] }[] = [];
    for (let at = 0; at < chosen.length; at += BATCH) {
      const done = await deleteMediaVideos(chosen.slice(at, at + BATCH).map((video) => video.key));
      deleted.push(...done.deleted);
      kept.push(...done.kept);
    }
    const said = [
      deleted.length ? `Deleted ${deleted.length === 1 ? nameOf(deleted[0]) : `${deleted.length} videos`}.` : "",
      kept.length ? `Kept ${kept.length}: a file on the site uses ${kept.length === 1 ? "it" : "them"}.` : "",
    ].filter(Boolean).join(" ");
    if (said) {
      showToast(said);
    }
    await load();
  } catch (cause) {
    if (cause instanceof PasswordRejected) {
      forget();
    }
    showToast(cause instanceof Error ? cause.message : "Could not delete the videos.", "error");
  } finally {
    busy.value = false;
  }
};

const spoken = computed(() =>
  making.value ? (reading.value < 1 ? `Reading ${nameOf(making.value)} to take a still…` : "Uploading still…") : made.value,
);

const addPoster = async (video: MediaVideo) => {
  if (making.value) {
    return;
  }
  const key = video.key;
  const controller = new AbortController();
  stopMaking = controller;
  making.value = key;
  made.value = "";
  reading.value = 0;
  const { [key]: _, ...others } = posterProblems.value;
  posterProblems.value = others;
  try {
    const still = await makePoster(key, (fraction) => (reading.value = fraction), controller.signal);
    const row = videos.value?.find((entry) => entry.key === key);
    if (row) {
      row.poster = still.url;
      if (!row.width || !row.height) {
        row.width = still.width || null;
        row.height = still.height || null;
      }
    }
    made.value = `Poster made for ${nameOf(key)}.`;
  } catch (cause) {
    if (!controller.signal.aborted) {
      if (cause instanceof PasswordRejected) {
        forget();
      }
      posterProblems.value = { ...posterProblems.value, [key]: cause instanceof Error ? cause.message : "Could not make its poster." };
    }
  } finally {
    stopMaking = null;
    making.value = "";
    await nextTick();
    if (list.value && !list.value.contains(document.activeElement)) {
      list.value.focus();
    }
  }
};

const cancelPoster = () => stopMaking?.abort();

onBeforeUnmount(cancelPoster);

const copy = async (video: MediaVideo) => {
  const tag = embedTag("video", video.url, embedExtra(videoFields(video.poster, video.width, video.height)));
  try {
    await navigator.clipboard.writeText(tag);
    copied.value = video.key;
  } catch {
    showToast("The clipboard would not take the tag.", "error");
  }
};
</script>

<template>
  <button
    ref="anchor"
    type="button"
    :class="['btn icon ghost', { 'is-locked': asking }]"
    :title="asking ? 'Unlock first to see the uploaded videos' : 'Videos in the media bucket'"
    aria-label="Videos"
    aria-haspopup="dialog"
    :aria-expanded="open"
    @click="toggle"
  >
    <Icon name="video" />
  </button>
  <Teleport to="body">
    <div v-if="open" ref="list" class="menu file-list site-list video-list" role="dialog" aria-label="Videos in the media bucket" tabindex="-1">
      <p v-if="problem" class="notice warn">
        {{ problem }}
        <button v-if="!asking" type="button" class="btn tiny" @click="load">Read again</button>
      </p>
      <SignIn
        v-if="asking"
        id="videos-password"
        v-model="password"
        @submit="load"
        @session="(token) => (signedIn(token), load())"
        @error="(message) => (problem = message)"
      />
      <template v-if="!asking && !problem">
        <p v-if="!videos" class="notice">Reading the bucket…</p>
        <p v-else-if="!videos.length" class="notice">No videos uploaded yet.</p>
        <div v-else class="video-list-head">
          <span>{{ videos.length }} video(s), {{ megabytes(total) }}</span>
          <button v-if="sweepable.length" type="button" class="btn tiny danger" :disabled="busy || making !== ''" @click="remove(sweepable)">
            Delete {{ sweepable.length }} unused
          </button>
        </div>
      </template>
      <p v-if="videos && !local" class="notice warn">This device's drafts could not be read, so no video is offered for deletion.</p>
      <p class="sr-only" aria-live="polite">{{ spoken }}</p>
      <div v-for="video in videos ?? []" :key="video.key" :class="['video-row', { 'is-unused': unused(video) }]">
        <img v-if="video.poster" class="video-row-still" :src="video.poster" alt="" loading="lazy" />
        <span v-else class="video-row-still"><Icon name="video" :size="16" /></span>
        <div class="video-row-text">
          <a class="file-list-title" :href="video.url" target="_blank" rel="noreferrer" :title="video.key">{{ nameOf(video.key) }}</a>
          <span class="video-row-meta">{{ megabytes(video.size) }} · {{ day(video.uploaded) }}</span>
          <span class="video-row-uses" :title="usesOf(video).join('\n')">
            {{ unused(video) ? (fresh(video) ? "Not used yet — uploaded today" : "Not used") : usesOf(video).length ? `In ${usesOf(video).join(", ")}` : "Not used on the site" }}
          </span>
          <span v-if="posterProblems[video.key]" class="video-row-problem" role="alert">{{ posterProblems[video.key] }}</span>
        </div>
        <div class="video-row-actions">
          <button
            v-if="!video.poster"
            type="button"
            class="btn tiny"
            title="Take a still from the video and upload it as its poster"
            :aria-disabled="making !== ''"
            @click="addPoster(video)"
          >
            {{ making === video.key ? (reading < 1 ? "Reading…" : "Uploading still…") : "Make poster" }}
          </button>
          <button v-if="making === video.key" type="button" class="btn tiny" @click="cancelPoster">Cancel</button>
          <button type="button" class="btn tiny" :title="'Copy its tag, to put it in a post'" @click="copy(video)">
            {{ copied === video.key ? "Copied" : "Tag" }}
          </button>
          <button v-if="unused(video)" type="button" class="btn tiny danger" :disabled="busy || making === video.key" @click="remove([video])">Delete</button>
        </div>
      </div>
    </div>
  </Teleport>
</template>
