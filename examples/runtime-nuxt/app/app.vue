<script setup lang="ts">
import { onMounted, ref } from "vue"
import { proposalStatusKey, type ProposalStatus } from "./editor"

const status = useState<ProposalStatus>(proposalStatusKey, () => "draft")
const mounted = ref(false)
onMounted(() => {
  mounted.value = true
})
</script>

<template>
  <main>
    <h1>Nuxt proposal editor</h1>
    <output aria-label="Proposal status">{{ status }}</output>
    <button :disabled="!mounted || status === 'submitted'" @click="status = 'submitted'">
      Submit proposal
    </button>
  </main>
</template>
