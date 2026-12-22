import type { Knex } from 'knex'

export async function up(knex: Knex): Promise<void> {
  await knex.schema.createTable('shard_snapshot', (t) => {
    t.text('id').primary()
    t.text('organization_id').notNullable().references('id').inTable('organization').onDelete('CASCADE')
    t.text('project_slug').notNullable()
    t.jsonb('durations').notNullable()
    t.timestamp('created_at', { useTz: false }).notNullable().defaultTo(knex.fn.now())
    t.index(['organization_id', 'project_slug', 'created_at'], 'shard_snapshot_project_created_idx')
  })
  await knex.schema.createTable('shard_plan', (t) => {
    t.text('organization_id').notNullable().references('id').inTable('organization').onDelete('CASCADE')
    t.text('project_slug').notNullable()
    t.text('group_key').notNullable()
    t.text('snapshot_id').notNullable().references('id').inTable('shard_snapshot').onDelete('CASCADE')
    t.primary(['organization_id', 'project_slug', 'group_key'])
    t.index(['snapshot_id'], 'shard_plan_snapshot_id_idx')
  })
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTableIfExists('shard_plan')
  await knex.schema.dropTableIfExists('shard_snapshot')
}
