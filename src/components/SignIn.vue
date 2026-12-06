<script setup lang="ts">
import { ref } from "vue";
import Icon from "./Icon.vue";
import { addPasskey, passkeysAvailable, signInWithPasskey } from "../lib/passkey.ts";

const password = defineModel<string>({ required: true });
defineProps<{ id: string; disabled?: boolean; inline?: boolean }>();
const emit = defineEmits<{ submit: []; session: [token: string]; error: [message: string] }>();

const field = ref<HTMLInputElement | null>(null);
const busy = ref(false);
const canPasskey = passkeysAvailable();

const withPasskey = async (ceremony: () => Promise<string | null>) => {
  busy.value = true;
  try {
    const token = await ceremony();
    if (token) {
      emit("session", token);
    }
  } catch (cause) {
    emit("error", cause instanceof Error ? cause.message : String(cause));
  } finally {
    busy.value = false;
  }
};

defineExpose({ focus: () => field.value?.focus() });
</script>

<template>
  <div :class="['field sign-in', { 'is-inline': inline }]">
    <label :for="id" :class="{ 'sr-only': inline }">Password</label>
    <div class="password-row">
      <input
        :id="id"
        ref="field"
        v-model="password"
        class="input"
        type="password"
        autocomplete="current-password"
        :placeholder="inline ? 'Password' : undefined"
        :autofocus="!canPasskey"
        @keydown.enter.prevent="emit('submit')"
      />
      <button
        v-if="canPasskey"
        type="button"
        :class="['btn', { 'icon passkey-icon': inline }]"
        :disabled="disabled || busy"
        :aria-label="inline ? 'Use a passkey' : undefined"
        :title="inline ? 'Use a passkey' : undefined"
        @click="withPasskey(signInWithPasskey)"
      >
        <Icon v-if="inline" name="fingerprint" :size="18" />
        <template v-else>Passkey</template>
      </button>
      <slot name="end" />
    </div>
    <button
      v-if="canPasskey && password"
      type="button"
      class="btn tiny save-passkey"
      :disabled="disabled || busy"
      @click="withPasskey(() => addPasskey(password))"
    >
      Save a passkey on this device
    </button>
  </div>
</template>
