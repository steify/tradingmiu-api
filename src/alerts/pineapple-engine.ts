/* Regra do Pineapple com as fontes de dados da API (usada nos testes e na volta de emergência PINEAPPLE_ISOLATED=false).
   Em produção as regras rodam isoladas: pineapple-host.ts → pineapple-child.ts. */
import { Market, feedOf } from './market';
import { PmcHooks, PmcParams, PmcRuleCore } from './pineapple-rule';
export { PmcHooks, PmcParams, pmcCompile } from './pineapple-rule';

export class PmcRule extends PmcRuleCore {
  static maxOwn = PmcRuleCore.maxOwn;
  constructor(market: Market, prog: unknown, p: PmcParams, tf: string, hooks: PmcHooks) { super(market as any, prog, p, tf, hooks, feedOf); }
}
