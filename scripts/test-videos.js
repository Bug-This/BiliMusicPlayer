// Live integration tests opt in to caller-supplied public videos.
module.exports = count => {
  const ids = (process.env.TEST_BVIDS || "").split(",").map(id => id.trim());
  if (ids.length < count || ids.slice(0, count).some(id => !/^BV[A-Za-z0-9]{10}$/.test(id))) {
    throw new Error("Set TEST_BVIDS to " + count + " comma-separated public BV IDs.");
  }
  return ids;
};
