const mongoose = require('mongoose');
const baseLogger = require('./logger');

const logger = baseLogger.createServiceLogger('mongodb');

const connectDB = async () => {
  try {
    const connStr = process.env.MONGO_URI || 'mongodb://127.0.0.1:27017/plenti_db';
    const conn = await mongoose.connect(connStr, {
      serverSelectionTimeoutMS: 5000
    });

    logger.info(`MongoDB connected: ${conn.connection.host}/${conn.connection.name}`);
  } catch (error) {
    logger.error(`MongoDB connection error: ${error.message}`);
    logger.warn('Running until a valid MONGO_URI is reachable or configured in server/.env');
  }
};

module.exports = connectDB;
