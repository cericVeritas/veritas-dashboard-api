// Properties
import Properties from "../properties";

// Database
import InviteModel from "../models/InviteModel";
import UserModel from "../models/UserModel";

// Security
import { authorize } from "../security/SecurityManager";

// Errors
import Errors from "../classes/Errors";
import ErrorManager from "../classes/ErrorManager";

import transporter from "../services/mailer";
import invitationEmail from "../templates/invitationEmail";
const { FEATURE_ROLES, featureAccess } = require('../services/featureRoles.cjs');
const inviteRoles = new Set(['user', 'admin', 'superadmin', 'contract', ...Object.values(FEATURE_ROLES)]);

async function inviteIssuer(req) {
    const id = req.user?.id ?? req.user?._id;
    const user = typeof id === 'string' && /^[a-f0-9]{24}$/i.test(id) ? await UserModel.get(id) : null;
    if (!user || (user.active ?? user._doc?.active) === false) return null;
    const roles = user.roles ?? user._doc?.roles;
    return featureAccess(roles, 'admin', 'superadmin') ? { id, roles } : null;
}

function mayIssue(issuer, role) {
    return issuer && inviteRoles.has(role) && (featureAccess(issuer.roles, 'superadmin') ||
        role === 'user' || role === 'admin' || (role !== 'superadmin' && featureAccess(issuer.roles, role)));
}



const InviteController = {


   init: router => {
     const baseUrl = `${Properties.API}/invite`;
     router.post(baseUrl + "", authorize(["ADMIN"]), InviteController.create);
     router.delete(baseUrl + "/:id", authorize(["ADMIN"]), InviteController.delete);
     router.get(baseUrl + "/:id", authorize([]), InviteController.get);
     router.get(baseUrl + "", authorize([]), InviteController.list);
     router.post(baseUrl + "/:id", authorize(["ADMIN"]), InviteController.update);
  
   },

   get: async (req, res) => {
     try {
       const result = await InviteModel.get(req.params.id);
       res.json(result);
     } catch (err) {
       const safeErr = ErrorManager.getSafeError(err);
       res.status(safeErr.status).json(safeErr);
     }
   },

    /**
     * InviteModel.create
     *   @description CRUD ACTION create
     *
     */
    create: async (req, res) => {
        try {
            const data = req.body;
            const role = data.role ?? 'user';
            if (!mayIssue(await inviteIssuer(req), role)) {
                return res.status(403).json({ error: "You cannot issue this role." });
            }
            let now = new Date();
            // let expires = new Date(now.getTime() + 1000 * 3600 * 24 * 30); // 30 days
            let expires = new Date(now.getTime() + 1000 * 3600); // 1 hour
            let inviteCode = Math.random().toString(36).substring(2, 15) + Math.random().toString(36).substring(2, 15);
            let d = {
                code: inviteCode,
                email: data.email,
                role,
                type: data.type,
                invitedBy: req.user.id,
                created: now,
                updated: now,
                expires: expires,
                organization: null,
                accountId: data.accountId
            }
            const result = await InviteModel.create(d);
            const invitationUrl = `https://dev.d14ehiegu4hr4c.amplifyapp.com/signup?invitecode=${inviteCode}`;
            const recipientName = data.firstname || data.firstName || data.name || "there";
            const mailOptions = {
                from: "ceric@veritasallies.com",
                to: data.email,
                subject: 'You are invited!',
                text: `You're Invited!\n\nHi ${recipientName},\n\nWe are excited to invite you to our upcoming event. View the invitation and secure your spot: ${invitationUrl}`,
                html: invitationEmail({
                    recipientName,
                    invitationUrl,
                    year: now.getFullYear()
                })
            };
            await transporter.sendMail(mailOptions);
            res.json(result);
        } catch (err) {
            const safeErr = ErrorManager.getSafeError(err);
            res.status(safeErr.status).json(safeErr);
        }
    },

    /**
     * InviteModel.delete
     *   @description CRUD ACTION delete
     *   @param ObjectId id Id
     *
     */
    delete: async (req, res) => {
        try {
            
            const result = await InviteModel.delete(req.params.id);
            res.json(result);
        } catch (err) {
            const safeErr = ErrorManager.getSafeError(err);
            res.status(safeErr.status).json(safeErr);
        }
    },

    /**
     * InviteModel.list
     *   @description CRUD ACTION list
     *
     */
    list: async (req, res) => {
        try {
            const result = await InviteModel.findByUser(req.user._id);
            res.json(result);
        } catch (err) {
            const safeErr = ErrorManager.getSafeError(err);
            res.status(safeErr.status).json(safeErr);
        }
    },

    /**
     * InviteModel.update
     *   @description CRUD ACTION update
     *   @param ObjectId id Id
     *
     */
    update: async (req, res) => {
        try {
            const issuer = await inviteIssuer(req);
            const invite = issuer ? await InviteModel.get(req.params.id) : null;
            const role = req.body.role ?? invite?.role;
            if (!invite || !mayIssue(issuer, role) ||
                (!featureAccess(issuer.roles, 'superadmin') && String(invite.invitedBy) !== issuer.id)) {
                return res.status(403).json({ error: "You cannot change this invitation." });
            }
            const result = await InviteModel.update({ ...req.body, _id: req.params.id, role });
            res.json(result);
        } catch (err) {
            const safeErr = ErrorManager.getSafeError(err);
            res.status(safeErr.status).json(safeErr);
        }
    },
};

export default {
    ...InviteController,
};
