import { deadLetterJobId } from '../jobs/deadLetters.js';
import { QUEUES, type QueueName, queue } from '../jobs/queues.js';
import { getContext } from '../middleware/requestContext.js';
import { DeadLetter } from '../models/deadLetter.js';
import { AppError } from '../utils/errors.js';

type DeadLetterDoc = InstanceType<typeof DeadLetter>;

export const toDeadLetterDTO = (d: DeadLetterDoc) => ({
  id: d.id as string,
  queue: d.queue,
  jobId: d.jobId,
  name: d.name,
  error: d.error,
  attemptsMade: d.attemptsMade,
  failedAt: d.failedAt,
  status: d.status,
  requeuedJobId: d.requeuedJobId ?? null,
  resolvedAt: d.resolvedAt ?? null,
});

// DeadLetter has no tenant plugin (it's global): filter orgId by hand, from the
// auth context. Only a dead letter still 'dead' can be acted on; claiming it
// with the status change first means two clicks can't requeue it twice.
async function claim(id: string, to: 'requeued' | 'discarded') {
  const orgId = getContext()!.orgId!;
  const claimed = await DeadLetter.findOneAndUpdate(
    { _id: id, orgId, status: 'dead' },
    { status: to, resolvedAt: new Date() },
    { returnDocument: 'after' },
  );
  if (claimed) return claimed;
  if (await DeadLetter.exists({ _id: id, orgId }))
    throw new AppError('DEAD_LETTER_RESOLVED', 409, 'This job was already requeued or discarded.');
  throw new AppError('DEAD_LETTER_NOT_FOUND', 404, 'Dead-letter job not found.');
}

const dropCopy = (d: DeadLetterDoc) =>
  queue('dead-letter').remove(deadLetterJobId(d.queue, d.jobId, d.jobCreatedAt));

// A fresh job with the same data (orgId and the original requestId included,
// so its logs trace back) on its original queue, with the normal retry policy.
export async function requeueDeadLetter(id: string) {
  const d = await claim(id, 'requeued');
  try {
    if (!QUEUES.includes(d.queue as QueueName)) throw new Error(`Unknown queue ${d.queue}`);
    const job = await queue(d.queue as QueueName).add(d.name, d.data);
    d.requeuedJobId = job.id!;
    await d.save();
  } catch (err) {
    await DeadLetter.updateOne({ _id: d._id }, { status: 'dead', resolvedAt: null });
    throw err;
  }
  await dropCopy(d);
  return toDeadLetterDTO(d);
}

// Kept for history; it just leaves the list of jobs to deal with.
export async function discardDeadLetter(id: string) {
  const d = await claim(id, 'discarded');
  await dropCopy(d);
  return toDeadLetterDTO(d);
}
