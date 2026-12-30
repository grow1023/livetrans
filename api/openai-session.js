import { ownerPost } from './_handler.js';
import { createLiveSession } from './_openai.js';

export default ownerPost(createLiveSession, { status: 201 });
