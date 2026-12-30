import { ownerPost } from './_handler.js';
import { readPhoto } from './_openai.js';

export default ownerPost(readPhoto);
