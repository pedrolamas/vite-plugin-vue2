<script setup>
import { ref } from 'vue'

const color = ref('red')
// not used by the style initially; the hmr test adds it
const bg = ref('rgb(0, 0, 255)')
</script>

<template>
  <div>
    <h2>CSS v-bind</h2>
    <span class="css-v-bind" @click="color = color === 'red' ? 'green' : 'red'"
      >This should be {{ color }}</span
    >
  </div>
</template>

<style scoped>
span {
  color: v-bind(color);
}
</style>
