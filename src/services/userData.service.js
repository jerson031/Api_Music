// src/services/userData.service.js
// Spec 009: borra TODOS los datos de un usuario en MongoDB. Idempotente:
// se puede reintentar sin dejar datos inconsistentes. Lo usan "Eliminar cuenta"
// (009) y la limpieza de cuentas huérfanas (008 CA-11).
const Event = require('../models/event.model');
const Comment = require('../models/comment.model');
const User = require('../models/user.model');

const deleteUserData = async (uid) => {
  // 1. Quitar sus asistencias y descontar los contadores
  const attendance = await Event.updateMany(
    { attendees: uid },
    { $pull: { attendees: uid }, $inc: { attendeesCount: -1 } }
  );

  // 1b. Sus guardados (♥, spec 019)
  await Event.updateMany({ savedBy: uid }, { $pull: { savedBy: uid } });

  // 2. Sus comentarios
  const ownComments = await Comment.deleteMany({ userId: uid });

  // 3. Sus eventos (activos y pasados) y los comentarios de esos eventos
  const events = await Event.find({ artistId: uid }).select('_id').lean();
  const eventIds = events.map((e) => e._id);
  const eventComments = eventIds.length
    ? await Comment.deleteMany({ eventId: { $in: eventIds } })
    : { deletedCount: 0 };
  const deletedEvents = await Event.deleteMany({ artistId: uid });

  // 4. El usuario
  const deletedUser = await User.deleteOne({ uid });

  const summary = {
    asistencias: attendance.modifiedCount,
    comentarios: ownComments.deletedCount + eventComments.deletedCount,
    eventos: deletedEvents.deletedCount,
    usuario: deletedUser.deletedCount,
  };
  console.log('Datos de usuario eliminados:', JSON.stringify(summary));
  return summary;
};

module.exports = { deleteUserData };
