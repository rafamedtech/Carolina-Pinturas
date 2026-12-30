<script setup lang="ts">
// Solo en `bun run dev:local`: entra con los usuarios ficticios del seed
// (supabase/seed.sql) sin escribir credenciales. El padre lo monta únicamente
// con `import.meta.dev` y Supabase en 127.0.0.1/localhost.
defineProps<{ users: { email: string, label: string }[], loading?: string }>()
const emit = defineEmits<{ select: [email: string, password: string] }>()
const LOCAL_PASSWORD = 'LocalDev-2026!'
</script>

<template>
  <section aria-labelledby="dev-quick-login-title" class="space-y-3 rounded-lg border border-dashed border-warning/60 p-4">
    <div>
      <h2 id="dev-quick-login-title" class="text-sm font-semibold text-highlighted">
        Entorno local
      </h2>
      <p class="text-xs text-muted">
        Entra con un usuario de prueba. Solo aparece con Supabase local.
      </p>
    </div>
    <div class="grid grid-cols-2 gap-2">
      <UButton
        v-for="user in users"
        :key="user.email"
        :label="user.label"
        color="warning"
        variant="soft"
        size="sm"
        block
        :loading="loading === user.email"
        :disabled="Boolean(loading)"
        @click="emit('select', user.email, LOCAL_PASSWORD)"
      />
    </div>
  </section>
</template>
