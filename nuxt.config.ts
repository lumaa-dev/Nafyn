import { execSync } from 'node:child_process'

// the commit this build comes from, shown at the bottom of Settings (GET /api/v1/version). The Docker build has no
// .git (.dockerignore), so CI hands it over as NUXT_BUILD_SHA; a local build asks git.
function buildSha(): string {
  const fromEnv = (process.env.NUXT_BUILD_SHA || '').trim()
  if (/^[0-9a-f]{7,40}$/i.test(fromEnv)) return fromEnv.toLowerCase()
  try {
    return execSync('git rev-parse HEAD', { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim().toLowerCase()
  } catch {
    return ''
  }
}

// https://nuxt.com/docs/api/configuration/nuxt-config
export default defineNuxtConfig({
  compatibilityDate: '2025-07-15',
  devtools: { enabled: import.meta.dev },

  css: ['~/assets/css/immersive.css', '~/assets/css/playlist.css'],

  // the lyrics renderer is Braccato's <braccato-lyrics> custom element (app/components/panels/LyricsPanel.vue),
  // registered in the browser by @braccato/core/element: Vue must leave the tag alone, not look for a component
  vue: {
    compilerOptions: {
      isCustomElement: (tag) => tag === 'braccato-lyrics'
    }
  },

  // no home page yet - land on the tracks library instead
  routeRules: {
    '/': { redirect: '/l/tracks' }
  },

  app: {
    head: {
      title: 'Nafyn',
      link: [
        { rel: 'manifest', href: '/manifest.json' }
      ],
      meta: [
        { name: 'theme-color', content: '#000000' },
        { name: 'mobile-web-app-capable', content: 'yes' },
        { name: 'apple-mobile-web-app-capable', content: 'yes' },
        { name: 'apple-mobile-web-app-status-bar-style', content: 'black-translucent' },
        { name: 'apple-mobile-web-app-title', content: 'Nafyn' }
      ]
    }
  },

  runtimeConfig: {
    // baked at build time, never read from the runtime environment
    buildSha: buildSha(),
    jwtSecret: process.env.JWT_SECRET || '',

    soulseekUsername: process.env.SOULSEEK_USERNAME || 'slskd',
    soulseekPassword: process.env.SOULSEEK_PASSWORD || 'slskd',
    soulseekHost: process.env.SOULSEEK_HOST || 'http://localhost:5030/',
    soulseekDownloadsPath: process.env.SOULSEEK_DOWNLOADS_PATH || '/music',

    domainsWhitelist: process.env.DOMAINS_WHITELIST || '',

    acoustidApiKey: process.env.ACOUSTID_API_KEY || '',
    // TheAudioDB artist bios and pictures; "123" is the free key TheAudioDB publishes for everyone (30 requests a minute)
    theaudiodbApiKey: process.env.THEAUDIODB_API_KEY || '123',

    public: {
      // GDPR art. 13: the person running the instance is the data controller, and a privacy notice has to
      // name them and say how to reach them. Nafyn ships the rest of the notice (/privacy) because what it
      // processes is a property of the software, but these two fields only the operator can fill in.
      // Blank is allowed - the page then says plainly that the operator hasn't published contact details.
      privacyController: process.env.NAFYN_PRIVACY_CONTROLLER || '',
      privacyContact: process.env.NAFYN_PRIVACY_CONTACT || ''
    }
  },

  vite: {
    optimizeDeps: {
      include: [
        '@vue/devtools-core',
        '@vue/devtools-kit',
      ]
    }
  },

  nitro: {
    // the fonts the highlight reel video draws with: a production build contains only .output, not app/assets, so they
    // have to travel inside it (server/core/insightsReel.ts reads them with useStorage("assets:fonts"))
    serverAssets: [{ baseName: "fonts", dir: "./app/assets/fonts" }],
    experimental: {
      websocket: true,
      openAPI: true
    },
    openAPI: {
      // SECURITY: the generated spec + Scalar UI enumerate every route, parameter and auth requirement to
      // anonymous visitors, which is a free map of the attack surface. Opt in explicitly per deployment.
      production: process.env.NAFYN_PUBLIC_OPENAPI === "true" ? "runtime" : false,
      meta: {
        title: "Nafyn API",
        description: "Nafyn API to easily control Soulseek from any HTTP client, including the Nafyn web interface.",
        version: "1.0.0"
      },
      ui: {
        scalar: {
          theme: "nuxt"
        }
      }
    }
  },

  modules: [
    '@nuxt/eslint',
    '@nuxt/content',
    '@nuxtjs/i18n'
  ],

  i18n: {
    locales: [
      { code: 'en', language: 'en-US', file: 'en.json' },
      { code: 'fr', language: 'fr-FR', file: 'fr.json' }
    ],
    defaultLocale: 'en',
    langDir: 'locales',
    strategy: 'no_prefix',
    // no locale switcher yet, so the whole UI just follows the browser's language
    detectBrowserLanguage: {
      useCookie: true,
      cookieKey: 'nafyn_locale',
      alwaysRedirect: false,
      fallbackLocale: 'en'
    }
  }
})