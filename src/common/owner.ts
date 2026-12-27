/** Escrita de alerta: a cláusula leva o id e o usuário do JWT. Só o id não isola. */
export function alertRuleKey(userId: string, id: string): { id: string; userId: string } {
  return { id, userId };
}
