<script setup lang="tsx">
import { ref } from 'vue'

// lang="tsx" keeps the script in its own module during dev
const color = ref<string>('rgb(255, 0, 0)')
// not used by the style initially; the hmr test adds it
const bg = ref<string>('rgb(0, 0, 255)')
</script>

<template>
  <div>
    <h2>CSS v-bind (tsx)</h2>
    <span class="css-v-bind-tsx">This should be red</span>
  </div>
</template>

<style scoped>
span {
  color: v-bind(color);
}
</style>
