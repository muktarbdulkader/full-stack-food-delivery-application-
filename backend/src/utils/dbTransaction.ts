import mongoose, { ClientSession } from 'mongoose';

let cachedIsReplicaSet: boolean | null = null;

export const isReplicaSetSupported = async (): Promise<boolean> => {
  if (cachedIsReplicaSet !== null) return cachedIsReplicaSet;
  try {
    const db = mongoose.connection.db;
    if (!db) return false;
    const hello = await db.admin().command({ hello: 1 });
    cachedIsReplicaSet = Boolean(hello.setName || hello.msg === 'isdbgrid');
    return cachedIsReplicaSet;
  } catch {
    cachedIsReplicaSet = false;
    return false;
  }
};

/**
 * Runs work inside a MongoDB multi-document ACID transaction when running on a replica set / mongos,
 * and falls back cleanly on standalone development instances while preserving error handling.
 */
export const runWithTransaction = async <T>(
  work: (session: ClientSession | null) => Promise<T>
): Promise<T> => {
  const supportsTx = await isReplicaSetSupported();
  if (!supportsTx) {
    return work(null);
  }

  const session = await mongoose.startSession();
  session.startTransaction();
  try {
    const result = await work(session);
    await session.commitTransaction();
    return result;
  } catch (err) {
    await session.abortTransaction();
    throw err;
  } finally {
    session.endSession();
  }
};
