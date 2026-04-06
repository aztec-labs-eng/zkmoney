const err = () => {
  throw new Error("child_process is not available in React Native")
}

module.exports = {
  spawn: err,
  exec: err,
  execFile: err,
  fork: err,
}
