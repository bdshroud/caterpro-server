import mongoose from "mongoose";
import type { Db, MongoClient } from "mongodb";

let isConnected = false;
let connectPromise: Promise<{ client: MongoClient; db: Db }> | null = null;

export async function connectDatabase(uri: string): Promise<{
  client: MongoClient;
  db: Db;
}> {
  if (!uri) {
    throw new Error("Database URI is required to connect to MongoDB");
  }

  if (mongoose.connection.readyState === 1 && isConnected) {
    const client = mongoose.connection.getClient() as unknown as MongoClient;
    return { client, db: client.db() };
  }

  if (!connectPromise) {
    connectPromise = (async () => {
      mongoose.set("strictQuery", true);
      await mongoose.connect(uri, {
        serverSelectionTimeoutMS: 10000,
      });

      isConnected = true;
      const client = mongoose.connection.getClient() as unknown as MongoClient;
      return { client, db: client.db() };
    })().catch((err) => {
      connectPromise = null;
      isConnected = false;
      throw err;
    });
  }

  return connectPromise;
}

export async function disconnectDatabase(): Promise<void> {
  connectPromise = null;
  if (mongoose.connection.readyState !== 0) {
    await mongoose.disconnect();
  }
  isConnected = false;
}

export function getMongoDatabase(): { client: MongoClient; db: Db } {
  if (mongoose.connection.readyState !== 1) {
    throw new Error("MongoDB is not connected");
  }
  const client = mongoose.connection.getClient() as unknown as MongoClient;
  return { client, db: client.db() };
}
