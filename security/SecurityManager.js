// Dependencies
import jsonwebtoken from "jsonwebtoken";
import cors from "cors";
import helmet from "helmet";
// Properties
import Properties from "../properties";
// Errors
import ErrorManager from "../classes/ErrorManager";
import Errors from "../classes/Errors";
import UserModel from "../models/UserModel";
const { featureAccess } = require("../services/featureRoles.cjs");

/**
 * Middleware JWT
 * @param {string, array} roles Authorized role, null for all
 */
export const authorize = (roles = []) => {
    // Roles param can be a single role string (e.g. Role.User or 'User')
    // or an array of roles (e.g. [Role.Admin, Role.User] or ['Admin', 'User'])
    if (typeof roles === "string") {
        roles = [roles];
    }

    return [
        // Authenticate JWT token and attach user to request object (req.user)
        async (req, res, next) => {
            let token =
                req.headers.authorization &&
                req.headers.authorization.replace("Bearer ", "");

           
            if (!token) {
                const safeErr = ErrorManager.getSafeError(
                    new Errors.INVALID_AUTH_HEADER()
                );
                res.status(safeErr.status).json(safeErr);
            } else {
                let decodedUser = null;

                try {
                    
                    decodedUser = jsonwebtoken.verify(
                        token,
                        Properties.TOKEN_SECRET
                    );
                    
                    // Check if user has required roles
                    if (decodedUser && hasRole(roles, decodedUser)) {
                        req.user = decodedUser;
                        next();
                    } else {
                        const safeErr = ErrorManager.getSafeError(
                            new Errors.UNAUTHORIZED()
                        );
                        return res.status(safeErr.status).json(safeErr);
                    }
                   
                } catch (err) {
                    
                    // Handle all JWT errors with a normalized response
                    return res.status(401).json({
                        error: 'invalid token',
                        message: 'Token verification failed',
                        status: 401
                    });
                }
            }
        },
    ];
};

export const initSecurity = (app) => {
    app.use(helmet());
    app.use(cors());
};

export const authorizeFeature = (...required) => async (req, res, next) => {
    try {
        const id = req.user?.id ?? req.user?._id;
        const user = typeof id === "string" && /^[a-f0-9]{24}$/i.test(id) ? await UserModel.get(id) : null;
        if (!user || (user.active ?? user._doc?.active) === false ||
            !featureAccess(user.roles ?? user._doc?.roles, ...required)) {
            return res.status(403).json({ error: "Your roles do not allow this feature." });
        }
    } catch (err) {
        const safeErr = ErrorManager.getSafeError(err, "Feature authorization failed");
        return res.status(safeErr.status).json(safeErr);
    }
    next();
};

// ---------------- UTILS FUNCTIONS ---------------- //

/**
 * Check if user has role (case-insensitive)
 * @param {*} roles String or array of roles to check
 * @param {*} user Current logged user
 */
var hasRole = function (roles, user) {
    
    // If no roles required, allow access
    if (roles == undefined || roles.length == 0) {
        return true;
    }
    
    // If user not defined, deny access
    if (!user) {
        return false;
    }
    
    // Ensure user.roles exists and is an array
    const userRoles = user.roles && Array.isArray(user.roles) ? user.roles : [];
    
    // Convert roles to lowercase for case-insensitive comparison
    const requiredRoles = roles.map(role => role.toLowerCase());
    const userRolesLower = userRoles.map(role => role.toLowerCase());
    
    // SUPERADMIN bypass - always allow access
    if (userRolesLower.includes('superadmin')) {
        return true;
    }
    
    // Check for PUBLIC access
    if (requiredRoles.includes('public')) {
        return true;
    }
    
    // Check for ADMIN access (case-insensitive)
    if (userRolesLower.includes('admin')) {
        return true;
    }
    
    // Check if user has any of the required roles
    for (let requiredRole of requiredRoles) {
        for (let userRole of userRolesLower) {
            if (requiredRole === userRole) {
                return true;
            }
        }
    }
    return false;
};

/**
 * Find value in array
 * @param {*} array1
 * @param {*} array2
 */
var findOne = function (array1, array2) {
    for (var i in array1) {
        for (var j in array2) {
            if (array1[i] == array2[j]) return true;
        }
    }

    return false;
};
