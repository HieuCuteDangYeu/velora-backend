// run inside the conversation-service container: node - <mode> < script ; reads ids from stdin? no: ids are embedded below by the caller
const mode = process.argv[2] || 'count';
const ids = JSON.parse(process.env.UX_IDS || '[]');
(async () => {
  const { PrismaClient } = require('@prisma/conversation-client');
  let url = process.env.CONVERSATION_DATABASE_URL;
  const router = process.env.CONVERSATION_MONGO_ROUTER;
  if (router) {
    const m = /^mongodb:\/\/(?:([^@/]*)@)?([^/?]+)(\/[^?]*)?(?:\?(.*))?$/.exec(url);
    const opts = (m[4] || '').split('&').filter(Boolean).filter((o) => !['replicaset', 'directconnection'].includes(o.split('=')[0].toLowerCase()));
    url = `mongodb://${m[1] ? m[1] + '@' : ''}${router}${m[3] || '/'}${opts.length ? '?' + opts.join('&') : ''}`;
  }
  const prisma = new PrismaClient({ datasources: { db: { url } } });
  const byName = await prisma.conversation.findMany({ where: { name: { startsWith: 'UX 13B ' } }, select: { id: true, name: true, createdAt: true, creatorId: true, participantIds: true } });
  const byId = await prisma.conversation.findMany({ where: { id: { in: ids } }, select: { id: true } });
  const nameSet = new Set(byName.map((c) => c.id));
  const report = { namedUX13B: byName.length, idsFromRun: ids.length, idsFoundById: byId.length, idsMissing: ids.filter((i) => !byId.some((c) => c.id === i)).length,
    namedButNotInRun: byName.filter((c) => !ids.includes(c.id)).map((c) => ({ id: c.id, name: c.name, createdAt: c.createdAt })),
    runIdsNotNamedUX: byId.filter((c) => !nameSet.has(c.id)).length,
    creators: [...new Set(byName.map((c) => c.creatorId))].length, participantsPerConv: [...new Set(byName.map((c) => c.participantIds.length))] };
  const target = ids.filter((i) => byId.some((c) => c.id === i) && nameSet.has(i));
  report.members = await prisma.conversationMember.count({ where: { conversationId: { in: target } } });
  report.messages = await prisma.message.count({ where: { conversationId: { in: target } } });
  if (mode === 'delete') {
    const extra = byName.filter((c) => !ids.includes(c.id)).map((c) => c.id);
    const all = [...target, ...(process.env.UX_ALSO_NAMED === '1' ? extra : [])];
    const msg = await prisma.message.deleteMany({ where: { conversationId: { in: all } } });
    const mem = await prisma.conversationMember.deleteMany({ where: { conversationId: { in: all } } });
    const conv = await prisma.conversation.deleteMany({ where: { id: { in: all }, name: { startsWith: 'UX 13B ' } } });
    report.allIds = all; report.deleted = { messages: msg.count, members: mem.count, conversations: conv.count };
    report.leftNamed = await prisma.conversation.count({ where: { name: { startsWith: 'UX 13B ' } } });
  }
  console.log(JSON.stringify(report));
  await prisma.$disconnect();
})().catch((e) => { console.error(String(e.message).slice(0, 300)); process.exit(1); });
