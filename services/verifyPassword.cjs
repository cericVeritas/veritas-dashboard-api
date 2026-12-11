async function verifyPassword(password, hash, compare) {
  if (typeof password !== 'string' || typeof hash !== 'string') return false;
  return compare(password, hash);
}

module.exports = { verifyPassword };
