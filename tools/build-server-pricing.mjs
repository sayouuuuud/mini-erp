import { build } from "esbuild";
import { mkdir } from "node:fs/promises";
await mkdir("server/generated", { recursive: true });
await build({
  stdin: {
    contents: `import {PricingEngine,INITIAL_PRICING_CONFIG} from './src/services/pricing/pricingEngine';
    import {context} from 'pricing-context';
    export function calculatePrice(input, config, tree, expenses=[]) {
      context.tree=tree; context.expenses=expenses;
      return PricingEngine.calculateSellingPrice(input,{...INITIAL_PRICING_CONFIG,...config});
    }`,
    resolveDir: process.cwd(),
  },
  bundle: true,
  platform: "node",
  format: "esm",
  outfile: "server/generated/pricing.mjs",
  logLevel: "silent",
  plugins: [
    {
      name: "server-pricing-context",
      setup(builder) {
        builder.onResolve({ filter: /^pricing-context$/ }, () => ({
          path: "context",
          namespace: "pricing",
        }));
        builder.onResolve({ filter: /database\/db$/ }, () => ({
          path: "db",
          namespace: "pricing",
        }));
        builder.onResolve({ filter: /financial\/jkrWalletEngine$/ }, () => ({
          path: "wallet",
          namespace: "pricing",
        }));
        builder.onResolve(
          { filter: /services\/eventBus$|^\.\.\/eventBus$/ },
          () => ({ path: "events", namespace: "pricing" }),
        );
        builder.onLoad({ filter: /.*/, namespace: "pricing" }, (args) => ({
          contents: {
            context: "export const context={tree:[],expenses:[]};",
            db: "import {context} from 'pricing-context'; export const db={getGameTree:()=>context.tree,getFirstShippingGameTree:()=>[],getExpenses:()=>context.expenses};",
            wallet: "export const JKRWalletEngine={};",
            events:
              "export const eventBus={publish(){}}; export const SYSTEM_EVENTS={};",
          }[args.path],
        }));
      },
    },
  ],
});
