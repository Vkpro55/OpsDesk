import express from 'express';
import { config } from './config/config.js';
import { errorHandler, notFound } from './middleware/error.js';
import { requestContext } from './middleware/requestContext.js';
import { adminRouter } from './routes/admin.js';
import { analyticsRouter } from './routes/analytics.js';
import { authRouter } from './routes/auth.js';
import { devRouter } from './routes/dev.js';
import { healthRouter } from './routes/health.js';
import { meRouter } from './routes/me.js';
import { invitesRouter } from './routes/invites.js';
import { membersRouter } from './routes/members.js';
import { notificationsRouter } from './routes/notifications.js';
import { orgRouter } from './routes/org.js';
import { reportsRouter } from './routes/reports.js';
import { slaRouter } from './routes/sla.js';
import { ticketsRouter } from './routes/tickets.js';
import { viewsRouter } from './routes/views.js';

const app = express();
app.set('trust proxy', config.trustProxy);
app.use(requestContext);
app.use(express.json());

app.use('/api/v1', healthRouter);
app.use('/api/v1/auth', authRouter);
app.use('/api/v1', meRouter);
app.use('/api/v1/members', membersRouter);
app.use('/api/v1/notifications', notificationsRouter);
app.use('/api/v1/invites', invitesRouter);
app.use('/api/v1/org', orgRouter);
app.use('/api/v1/tickets', ticketsRouter);
app.use('/api/v1/reports', reportsRouter);
app.use('/api/v1/admin', adminRouter);
app.use('/api/v1/sla', slaRouter);
app.use('/api/v1/views', viewsRouter);
app.use('/api/v1/analytics', analyticsRouter);
if (config.nodeEnv !== 'production') app.use('/api/v1/dev', devRouter);

app.use(notFound);
app.use(errorHandler);

export default app;
