import { SavedView } from '../models/savedView.js';
import { AppError } from '../utils/errors.js';
import { isDuplicateKey } from './auth.js';
import { viewer } from './tickets.js';

const MAX_VIEWS = 20;

type ViewDoc = InstanceType<typeof SavedView>;
export const toViewDTO = (v: ViewDoc) => ({ id: v.id as string, name: v.name, filters: Object.fromEntries(v.filters) });

// Views belong to one user: every query adds userId: me on top of the tenant filter.
export const listViews = () => SavedView.find({ userId: viewer().userId }).sort({ createdAt: 1 });

export async function createView(name: string, filters: Record<string, string>) {
  const { userId } = viewer();
  if ((await SavedView.countDocuments({ userId })) >= MAX_VIEWS)
    throw new AppError('TOO_MANY_VIEWS', 409, `You can save up to ${MAX_VIEWS} views.`);
  try {
    return await SavedView.create({ userId, name, filters });
  } catch (err) {
    if (isDuplicateKey(err, 'name')) throw new AppError('VIEW_NAME_TAKEN', 409, 'You already have a view with this name.');
    throw err;
  }
}

export async function deleteView(id: string) {
  const { deletedCount } = await SavedView.deleteOne({ _id: id, userId: viewer().userId });
  if (!deletedCount) throw new AppError('VIEW_NOT_FOUND', 404, 'View not found.');
}
