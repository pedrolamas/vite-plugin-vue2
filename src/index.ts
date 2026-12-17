import fs from 'node:fs'
import { createFilter, mergeAlias, normalizePath } from 'vite'
import type { Plugin, ResolvedConfig, ViteDevServer } from 'vite'
import {
  exactRegex,
  makeIdFiltersToMatchWithQuery
} from '@rolldown/pluginutils'
import type {
  SFCBlock,
  SFCScriptCompileOptions,
  SFCStyleCompileOptions,
  SFCTemplateCompileOptions
} from 'vue/compiler-sfc'
import type * as _compiler from 'vue/compiler-sfc'
import { resolveCompiler } from './compiler'
import { parseVueRequest } from './utils/query'
import { getDescriptor, getSrcDescriptor } from './utils/descriptorCache'
import { assertFileLoadingAllowed } from './utils/fsServe'
import { getResolvedScript } from './script'
import { transformMain } from './main'
import { handleHotUpdate } from './handleHotUpdate'
import { transformTemplateAsModule } from './template'
import { transformStyle } from './style'
import { NORMALIZER_ID, normalizerCode } from './utils/componentNormalizer'
import { HMR_RUNTIME_ID, hmrRuntimeCode } from './utils/hmrRuntime'

export { parseVueRequest } from './utils/query'
export type { VueQuery } from './utils/query'

export interface Options {
  include?: string | RegExp | (string | RegExp)[]
  exclude?: string | RegExp | (string | RegExp)[]

  isProduction?: boolean

  // options to pass on to vue/compiler-sfc
  script?: Partial<Pick<SFCScriptCompileOptions, 'babelParserPlugins'>>
  template?: Partial<
    Pick<
      SFCTemplateCompileOptions,
      | 'compiler'
      | 'compilerOptions'
      | 'preprocessOptions'
      | 'transpileOptions'
      | 'transformAssetUrls'
      | 'transformAssetUrlsOptions'
    >
  >
  style?: Partial<Pick<SFCStyleCompileOptions, 'trim'>>

  // customElement?: boolean | string | RegExp | (string | RegExp)[]
  // reactivityTransform?: boolean | string | RegExp | (string | RegExp)[]
  compiler?: typeof _compiler
}

export interface ResolvedOptions extends Options {
  compiler: typeof _compiler
  root: string
  sourceMap: boolean
  cssDevSourcemap: boolean
  devServer?: ViteDevServer
  viteConfig?: ResolvedConfig
  devToolsEnabled?: boolean
}

function toArray<T>(value: T | T[] | undefined): T[] {
  return value == null ? [] : Array.isArray(value) ? value : [value]
}

export default function vuePlugin(rawOptions: Options = {}): Plugin {
  const {
    include = /\.vue$/,
    exclude
    // customElement = /\.ce\.vue$/,
    // reactivityTransform = false
  } = rawOptions

  const filter = createFilter(include, exclude)

  const vueQueryFilter = /[?&]vue\b/
  const idFilter = [
    exactRegex(NORMALIZER_ID),
    exactRegex(HMR_RUNTIME_ID),
    vueQueryFilter
  ]
  const transformIdFilter = {
    include: [
      ...makeIdFiltersToMatchWithQuery(toArray(include)),
      vueQueryFilter
    ],
    exclude: exclude
      ? makeIdFiltersToMatchWithQuery(toArray(exclude))
      : undefined
  }

  let options: ResolvedOptions = {
    isProduction: process.env.NODE_ENV === 'production',
    compiler: null as any, // to be set in configResolved
    ...rawOptions,
    include,
    exclude,
    // customElement,
    // reactivityTransform,
    root: process.cwd(),
    sourceMap: true,
    cssDevSourcemap: false,
    devToolsEnabled: process.env.NODE_ENV !== 'production'
  }

  return {
    name: 'vite:vue2',

    handleHotUpdate(ctx) {
      ctx.server.ws.send({
        type: 'custom',
        event: 'file-changed',
        data: { file: normalizePath(ctx.file) }
      })

      if (!filter(ctx.file)) {
        return
      }
      return handleHotUpdate(ctx, options)
    },

    config(config) {
      return {
        resolve: {
          alias: mergeAlias(
            [{ find: 'vue', replacement: 'vue/dist/vue.runtime.esm.js' }],
            config.resolve?.alias
          )
        }
      }
    },

    configResolved(config) {
      const { compiler, ...rest } = options
      options = {
        compiler: compiler ?? resolveCompiler(config.root),
        ...rest,
        root: config.root,
        viteConfig: config,
        isProduction: config.isProduction,
        sourceMap: config.command === 'build' ? !!config.build.sourcemap : true,
        cssDevSourcemap:
          config.dev.sourcemap?.css ?? config.css?.devSourcemap ?? false,
        devToolsEnabled: !config.isProduction
      }

      // suppress warnings for scoped CSS pseudo selectors that lightningcss
      // does not recognize; they are compiled away by `transformStyle`
      const _warn = config.logger.warn
      config.logger.warn = (...args) => {
        const msg = args[0]
        if (
          /\[lightningcss\] '(deep|v-deep|global)' is not recognized as a valid pseudo-/.test(
            msg
          )
        ) {
          return
        }
        _warn(...args)
      }
    },

    configureServer(server) {
      options.devServer = server
    },

    buildStart() {
      options.compiler = options.compiler || resolveCompiler(options.root)
    },

    resolveId: {
      filter: { id: idFilter },
      async handler(id) {
        // component export helper
        if (id === NORMALIZER_ID || id === HMR_RUNTIME_ID) {
          return id
        }
        // serve sub-part requests (*?vue) as virtual modules
        if (parseVueRequest(id).query.vue) {
          return id
        }
      }
    },

    load: {
      filter: { id: idFilter },
      handler(id, opt) {
        const ssr = opt?.ssr === true
        if (id === NORMALIZER_ID) {
          return normalizerCode
        }
        if (id === HMR_RUNTIME_ID) {
          return hmrRuntimeCode
        }

        const { filename, query } = parseVueRequest(id)
        // select corresponding block for sub-part virtual modules
        if (query.vue) {
          if (query.src) {
            assertFileLoadingAllowed(options, this.environment.config, filename)
            try {
              return fs.readFileSync(filename, 'utf-8')
            } catch (error) {
              const owner = getSrcDescriptor(filename, query)?.filename
              const suffix = owner ? ` imported by ${owner}` : ''
              throw this.error(
                `Failed to load ${
                  query.type || 'block'
                } src "${filename}"${suffix}: ${
                  error instanceof Error ? error.message : String(error)
                }`
              )
            }
          }
          const descriptor = getDescriptor(
            filename,
            options,
            this.environment.config
          )!
          let block: SFCBlock | null | undefined
          if (query.type === 'script') {
            // handle <script> + <script setup> merge via compileScript()
            block = getResolvedScript(descriptor, ssr)
          } else if (query.type === 'template') {
            block = descriptor.template!
          } else if (query.type === 'style') {
            block = descriptor.styles[query.index!]
          } else if (query.index != null) {
            block = descriptor.customBlocks[query.index]
          }
          if (block) {
            return {
              code: block.content,
              map: block.map as any
            }
          }
        }
      }
    },

    transform: {
      filter: { id: transformIdFilter },
      async handler(code, id, opt) {
        const ssr = opt?.ssr === true
        const { filename, query } = parseVueRequest(id)
        if (query.raw) {
          return
        }
        if (!filter(filename) && !query.vue) {
          // if (
          //   !query.vue &&
          //   refTransformFilter(filename) &&
          //   options.compiler.shouldTransformRef(code)
          // ) {
          //   return options.compiler.transformRef(code, {
          //     filename,
          //     sourceMap: true
          //   })
          // }
          return
        }

        if (!query.vue) {
          // main request
          return transformMain(code, filename, options, this, ssr)
        } else {
          // sub block request
          const descriptor = query.src
            ? getSrcDescriptor(filename, query)!
            : getDescriptor(filename, options, this.environment.config)!

          if (query.src) {
            this.addWatchFile(filename)
          }

          if (query.type === 'template') {
            return {
              code: await transformTemplateAsModule(
                code,
                descriptor,
                options,
                this,
                ssr
              ),
              map: {
                mappings: ''
              }
            }
          } else if (query.type === 'style') {
            return transformStyle(
              code,
              descriptor,
              Number(query.index),
              options,
              this,
              filename
            )
          }
        }
      }
    }
  }
}
