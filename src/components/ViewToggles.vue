<script setup lang="ts">
import { canDim } from "../editor/dim.ts";
import type { Settings } from "../lib/settings.ts";
import Icon from "./Icon.vue";

const props = defineProps<{ settings: Settings; dark: boolean }>();
const emit = defineEmits<{ settings: [patch: Partial<Settings>] }>();

const dimmable = canDim();
</script>

<template>
  <button
    v-if="dimmable"
    type="button"
    :class="['tool', { 'is-active': props.settings.dimText }]"
    :title="props.settings.dimText ? 'Dim text — on: only the sentence you are writing stays lit' : 'Dim text — fade all but the sentence you are writing'"
    aria-label="Dim text except the current sentence"
    :aria-pressed="props.settings.dimText"
    @click="emit('settings', { dimText: !props.settings.dimText })"
  >
    <Icon name="dim" />
  </button>
  <button
    type="button"
    :class="['tool', { 'is-active': props.settings.focusMode }]"
    :title="props.settings.focusMode ? 'Leave focus mode' : 'Focus mode — hides the toolbar and the draft rail'"
    aria-label="Focus mode"
    :aria-pressed="props.settings.focusMode"
    @click="emit('settings', { focusMode: !props.settings.focusMode })"
  >
    <Icon name="focus" />
  </button>
  <button
    type="button"
    class="tool"
    :title="props.dark ? 'Switch to light' : 'Switch to dark'"
    :aria-label="props.dark ? 'Switch to light' : 'Switch to dark'"
    @click="emit('settings', { theme: props.dark ? 'light' : 'dark' })"
  >
    <Icon :name="props.dark ? 'sun' : 'moon'" />
  </button>
</template>
