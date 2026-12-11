// https://nuxt.com/docs/api/configuration/nuxt-config
import { dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { nuxtSharedLayer } from './scripts/nuxt-shared-layer.mjs'

// NUXT_SHARED_LOCAL=1 usa ../nuxt-shared en vez del paquete publicado (solo local).
const sharedLayer = nuxtSharedLayer(dirname(fileURLToPath(import.meta.url)))

export default defineNuxtConfig({
  extends: [sharedLayer.layer],
  modules: ['@nuxt/eslint', '@nuxt/ui', '@vueuse/nuxt'],

  $development: {
    runtimeConfig: {
      public: {
        // Local compatibility while existing developer environments migrate
        // from NUXT_PUBLIC_SUPABASE_KEY to the publishable-key convention.
        supabasePublishableKey: process.env.NUXT_PUBLIC_SUPABASE_KEY || ''
      }
    }
  },

  devtools: {
    enabled: true
  },

  css: ['~/assets/css/main.css'],

  ui: {
    theme: {
      defaultVariants: {
        size: 'xl'
      }
    }
  },

  runtimeConfig: {
    // Server-only sb_secret_ key, used exclusively to write product images to Storage.
    supabaseSecretKey: '',
    siigo: {
      apiUrl: 'https://api.siigo.mx',
      username: '',
      accessKey: '',
      applicationId: 'CarolinaPinturas',
      invoiceWritesEnabled: false,
      fiscalWritesEnabled: false
    },
    // CVR-21: consulta de solo lectura de órdenes de Carrocería en CVR (solo servidor).
    cvrIntegration: {
      url: '',
      token: ''
    },
    // CVR-23.1: token del aviso de pedidos, que modifica gastos en CVR (NUXT_CVR_SYNC_TOKEN, solo servidor).
    cvrSyncToken: '',
    public: {
      siteUrl: 'http://localhost:3000',
      supabaseUrl: '',
      supabasePublishableKey: ''
    }
  },
  alias: sharedLayer.alias,

  routeRules: {
    '/api/**': {
      cors: false,
      headers: {
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
        'X-Frame-Options': 'DENY',
        'Referrer-Policy': 'same-origin'
      }
    }
  },

  compatibilityDate: '2024-07-11',

  vite: {
    optimizeDeps: {
      include: ['zod']
    }
  },

  eslint: {
    config: {
      stylistic: {
        commaDangle: 'never',
        braceStyle: '1tbs'
      }
    }
  }
})
