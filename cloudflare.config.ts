import { defineConfig } from 'cf/config'

export default defineConfig({
  worker: {
    name: 'skybuds',
    compatibilityDate: '2026-12-01',
    domains: ['skybuds.benjylarcher.com']
  }
})
