import { AsyncLocalStorage } from 'node:async_hooks';
import mongoose, { ClientSession } from 'mongoose';
import { config } from '../config/config.js';

export const connectDB = async () => {
  try {
    await mongoose.connect(config.mongoUrl);
    console.log('MongoDB connected successfully');
  } catch (error) {
    console.error('Error connecting to MongoDB: ', error);
    process.exit(1);
  }
};

mongoose.set('transactionAsyncLocalStorage', true);

const commitHooks = new AsyncLocalStorage<(() => void)[]>();

// Hooks from a retried or aborted attempt are dropped; only the committed
// attempt's hooks run.
export async function withTransaction<T>(
  fn: (session: ClientSession) => Promise<T>,
): Promise<T> {
  const hooks: (() => void)[] = [];
  const result = await commitHooks.run(hooks, () =>
    mongoose.connection.transaction((session) => {
      hooks.length = 0;
      return fn(session);
    }),
  );
  for (const hook of hooks) hook();
  return result;
}

// Runs fn after the surrounding transaction commits, never if it rolls back.
export function onCommit(fn: () => void) {
  const hooks = commitHooks.getStore();
  if (hooks) hooks.push(fn);
  else fn();
}
