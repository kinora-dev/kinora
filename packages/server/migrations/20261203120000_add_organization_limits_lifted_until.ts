import type { Knex } from 'knex'

// Operator override: a workspace has no plan caps and no run retention until this date (an evaluation).
export async function up(knex: Knex): Promise<void> {
  await knex.schema.alterTable('organization', (t) => {
    t.timestamp('limits_lifted_until').nullable()
  })
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.alterTable('organization', (t) => {
    t.dropColumn('limits_lifted_until')
  })
}
