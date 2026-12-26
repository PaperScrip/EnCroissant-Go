/*
 * Runtime dlopen trampoline for OpenCL 1.0-1.2 on Android arm64-v8a.
 * Compiled into a static archive (libOpenCL.a) so libOpenCL.so NEVER
 * appears in DT_NEEDED of liblc0.so.
 *
 * Probes standard Android vendor OpenCL paths via dlopen() at runtime.
 * If OpenCL is unavailable (e.g. linker namespace restriction), returns
 * CL_PLATFORM_NOT_FOUND_KHR (-1001) from clGetPlatformIDs so Lc0 can
 * cleanly fall back to its compiled-in Eigen CPU backend.
 */
#define CL_TARGET_OPENCL_VERSION 120
#define CL_USE_DEPRECATED_OPENCL_1_1_APIS
#define CL_USE_DEPRECATED_OPENCL_1_2_APIS
#include <CL/cl.h>
#include <dlfcn.h>
#include <pthread.h>
#include <stddef.h>

#ifndef CL_PLATFORM_NOT_FOUND_KHR
#define CL_PLATFORM_NOT_FOUND_KHR -1001
#endif

static void* g_ocl_handle = NULL;
static pthread_once_t g_ocl_once = PTHREAD_ONCE_INIT;

static void ocl_init_once(void) {
  static const char* const kPaths[] = {
    "libOpenCL.so",
    "libOpenCL.so.1",
    "/vendor/lib64/libOpenCL.so",
    "/system/vendor/lib64/libOpenCL.so",
    "/vendor/lib64/egl/libGLES_mali.so",
    "/system/lib64/libOpenCL.so",
  };
  for (size_t i = 0; i < sizeof(kPaths) / sizeof(kPaths[0]); ++i) {
    void* h = dlopen(kPaths[i], RTLD_NOW | RTLD_LOCAL);
    if (h != NULL) {
      if (dlsym(h, "clGetPlatformIDs") != NULL) {
        g_ocl_handle = h;
        return;
      }
      dlclose(h);
    }
  }
}

static void* ocl_sym(const char* name) {
  pthread_once(&g_ocl_once, ocl_init_once);
  if (g_ocl_handle == NULL) return NULL;
  return dlsym(g_ocl_handle, name);
}

#define OCL_CALL_INT(fn, err_val, sig, args)            \
  CL_API_ENTRY cl_int CL_API_CALL fn sig {              \
    typedef cl_int (CL_API_CALL *pfn_t) sig;            \
    pfn_t pfn = (pfn_t)ocl_sym(#fn);                    \
    if (!pfn) return (err_val);                         \
    return pfn args;                                    \
  }

#define OCL_CALL_PTR_ERR(ret_t, fn, sig, args)          \
  CL_API_ENTRY ret_t CL_API_CALL fn sig {               \
    typedef ret_t (CL_API_CALL *pfn_t) sig;             \
    pfn_t pfn = (pfn_t)ocl_sym(#fn);                    \
    if (!pfn) {                                         \
      if (errcode_ret) *errcode_ret = CL_INVALID_PLATFORM; \
      return NULL;                                      \
    }                                                   \
    return pfn args;                                    \
  }

#define OCL_CALL_PTR(ret_t, fn, sig, args)              \
  CL_API_ENTRY ret_t CL_API_CALL fn sig {               \
    typedef ret_t (CL_API_CALL *pfn_t) sig;             \
    pfn_t pfn = (pfn_t)ocl_sym(#fn);                    \
    if (!pfn) return NULL;                              \
    return pfn args;                                    \
  }

/* Platform API */
CL_API_ENTRY cl_int CL_API_CALL clGetPlatformIDs(
    cl_uint num_entries, cl_platform_id* platforms, cl_uint* num_platforms) {
  typedef cl_int (CL_API_CALL *pfn_t)(cl_uint, cl_platform_id*, cl_uint*);
  pfn_t pfn = (pfn_t)ocl_sym("clGetPlatformIDs");
  if (!pfn) {
    if (num_platforms) *num_platforms = 0;
    return CL_PLATFORM_NOT_FOUND_KHR;
  }
  return pfn(num_entries, platforms, num_platforms);
}

OCL_CALL_INT(clGetPlatformInfo, CL_INVALID_PLATFORM,
  (cl_platform_id platform, cl_platform_info param_name, size_t param_value_size, void* param_value, size_t* param_value_size_ret),
  (platform, param_name, param_value_size, param_value, param_value_size_ret))

/* Device API */
OCL_CALL_INT(clGetDeviceIDs, CL_DEVICE_NOT_FOUND,
  (cl_platform_id platform, cl_device_type device_type, cl_uint num_entries, cl_device_id* devices, cl_uint* num_devices),
  (platform, device_type, num_entries, devices, num_devices))

OCL_CALL_INT(clGetDeviceInfo, CL_INVALID_DEVICE,
  (cl_device_id device, cl_device_info param_name, size_t param_value_size, void* param_value, size_t* param_value_size_ret),
  (device, param_name, param_value_size, param_value, param_value_size_ret))

OCL_CALL_INT(clCreateSubDevices, CL_INVALID_DEVICE,
  (cl_device_id in_device, const cl_device_partition_property* properties, cl_uint num_devices, cl_device_id* out_devices, cl_uint* num_devices_ret),
  (in_device, properties, num_devices, out_devices, num_devices_ret))

OCL_CALL_INT(clRetainDevice, CL_INVALID_DEVICE, (cl_device_id device), (device))
OCL_CALL_INT(clReleaseDevice, CL_INVALID_DEVICE, (cl_device_id device), (device))

/* Context API */
OCL_CALL_PTR_ERR(cl_context, clCreateContext,
  (const cl_context_properties* properties, cl_uint num_devices, const cl_device_id* devices,
   void (CL_CALLBACK *pfn_notify)(const char*, const void*, size_t, void*), void* user_data, cl_int* errcode_ret),
  (properties, num_devices, devices, pfn_notify, user_data, errcode_ret))

OCL_CALL_PTR_ERR(cl_context, clCreateContextFromType,
  (const cl_context_properties* properties, cl_device_type device_type,
   void (CL_CALLBACK *pfn_notify)(const char*, const void*, size_t, void*), void* user_data, cl_int* errcode_ret),
  (properties, device_type, pfn_notify, user_data, errcode_ret))

OCL_CALL_INT(clRetainContext, CL_INVALID_CONTEXT, (cl_context context), (context))
OCL_CALL_INT(clReleaseContext, CL_INVALID_CONTEXT, (cl_context context), (context))
OCL_CALL_INT(clGetContextInfo, CL_INVALID_CONTEXT,
  (cl_context context, cl_context_info param_name, size_t param_value_size, void* param_value, size_t* param_value_size_ret),
  (context, param_name, param_value_size, param_value, param_value_size_ret))

/* Command Queue API */
OCL_CALL_PTR_ERR(cl_command_queue, clCreateCommandQueue,
  (cl_context context, cl_device_id device, cl_command_queue_properties properties, cl_int* errcode_ret),
  (context, device, properties, errcode_ret))

OCL_CALL_INT(clRetainCommandQueue, CL_INVALID_COMMAND_QUEUE, (cl_command_queue command_queue), (command_queue))
OCL_CALL_INT(clReleaseCommandQueue, CL_INVALID_COMMAND_QUEUE, (cl_command_queue command_queue), (command_queue))
OCL_CALL_INT(clGetCommandQueueInfo, CL_INVALID_COMMAND_QUEUE,
  (cl_command_queue command_queue, cl_command_queue_info param_name, size_t param_value_size, void* param_value, size_t* param_value_size_ret),
  (command_queue, param_name, param_value_size, param_value, param_value_size_ret))

/* Memory Object API */
OCL_CALL_PTR_ERR(cl_mem, clCreateBuffer,
  (cl_context context, cl_mem_flags flags, size_t size, void* host_ptr, cl_int* errcode_ret),
  (context, flags, size, host_ptr, errcode_ret))

OCL_CALL_PTR_ERR(cl_mem, clCreateSubBuffer,
  (cl_mem buffer, cl_mem_flags flags, cl_buffer_create_type buffer_create_type, const void* buffer_create_info, cl_int* errcode_ret),
  (buffer, flags, buffer_create_type, buffer_create_info, errcode_ret))

OCL_CALL_PTR_ERR(cl_mem, clCreateImage,
  (cl_context context, cl_mem_flags flags, const cl_image_format* image_format, const cl_image_desc* image_desc, void* host_ptr, cl_int* errcode_ret),
  (context, flags, image_format, image_desc, host_ptr, errcode_ret))

OCL_CALL_PTR_ERR(cl_mem, clCreateImage2D,
  (cl_context context, cl_mem_flags flags, const cl_image_format* image_format, size_t image_width, size_t image_height, size_t image_row_pitch, void* host_ptr, cl_int* errcode_ret),
  (context, flags, image_format, image_width, image_height, image_row_pitch, host_ptr, errcode_ret))

OCL_CALL_PTR_ERR(cl_mem, clCreateImage3D,
  (cl_context context, cl_mem_flags flags, const cl_image_format* image_format, size_t image_width, size_t image_height, size_t image_depth, size_t image_row_pitch, size_t image_slice_pitch, void* host_ptr, cl_int* errcode_ret),
  (context, flags, image_format, image_width, image_height, image_depth, image_row_pitch, image_slice_pitch, host_ptr, errcode_ret))

OCL_CALL_INT(clRetainMemObject, CL_INVALID_MEM_OBJECT, (cl_mem memobj), (memobj))
OCL_CALL_INT(clReleaseMemObject, CL_INVALID_MEM_OBJECT, (cl_mem memobj), (memobj))
OCL_CALL_INT(clGetSupportedImageFormats, CL_INVALID_CONTEXT,
  (cl_context context, cl_mem_flags flags, cl_mem_object_type image_type, cl_uint num_entries, cl_image_format* image_formats, cl_uint* num_image_formats),
  (context, flags, image_type, num_entries, image_formats, num_image_formats))
OCL_CALL_INT(clGetMemObjectInfo, CL_INVALID_MEM_OBJECT,
  (cl_mem memobj, cl_mem_info param_name, size_t param_value_size, void* param_value, size_t* param_value_size_ret),
  (memobj, param_name, param_value_size, param_value, param_value_size_ret))
OCL_CALL_INT(clGetImageInfo, CL_INVALID_MEM_OBJECT,
  (cl_mem image, cl_image_info param_name, size_t param_value_size, void* param_value, size_t* param_value_size_ret),
  (image, param_name, param_value_size, param_value, param_value_size_ret))
OCL_CALL_INT(clSetMemObjectDestructorCallback, CL_INVALID_MEM_OBJECT,
  (cl_mem memobj, void (CL_CALLBACK *pfn_notify)(cl_mem, void*), void* user_data),
  (memobj, pfn_notify, user_data))

/* Sampler API */
OCL_CALL_PTR_ERR(cl_sampler, clCreateSampler,
  (cl_context context, cl_bool normalized_coords, cl_addressing_mode addressing_mode, cl_filter_mode filter_mode, cl_int* errcode_ret),
  (context, normalized_coords, addressing_mode, filter_mode, errcode_ret))
OCL_CALL_INT(clRetainSampler, CL_INVALID_SAMPLER, (cl_sampler sampler), (sampler))
OCL_CALL_INT(clReleaseSampler, CL_INVALID_SAMPLER, (cl_sampler sampler), (sampler))
OCL_CALL_INT(clGetSamplerInfo, CL_INVALID_SAMPLER,
  (cl_sampler sampler, cl_sampler_info param_name, size_t param_value_size, void* param_value, size_t* param_value_size_ret),
  (sampler, param_name, param_value_size, param_value, param_value_size_ret))

/* Program Object API */
OCL_CALL_PTR_ERR(cl_program, clCreateProgramWithSource,
  (cl_context context, cl_uint count, const char** strings, const size_t* lengths, cl_int* errcode_ret),
  (context, count, strings, lengths, errcode_ret))
OCL_CALL_PTR_ERR(cl_program, clCreateProgramWithBinary,
  (cl_context context, cl_uint num_devices, const cl_device_id* device_list, const size_t* lengths, const unsigned char** binaries, cl_int* binary_status, cl_int* errcode_ret),
  (context, num_devices, device_list, lengths, binaries, binary_status, errcode_ret))
OCL_CALL_PTR_ERR(cl_program, clCreateProgramWithBuiltInKernels,
  (cl_context context, cl_uint num_devices, const cl_device_id* device_list, const char* kernel_names, cl_int* errcode_ret),
  (context, num_devices, device_list, kernel_names, errcode_ret))
OCL_CALL_INT(clRetainProgram, CL_INVALID_PROGRAM, (cl_program program), (program))
OCL_CALL_INT(clReleaseProgram, CL_INVALID_PROGRAM, (cl_program program), (program))
OCL_CALL_INT(clBuildProgram, CL_INVALID_PROGRAM,
  (cl_program program, cl_uint num_devices, const cl_device_id* device_list, const char* options, void (CL_CALLBACK *pfn_notify)(cl_program, void*), void* user_data),
  (program, num_devices, device_list, options, pfn_notify, user_data))
OCL_CALL_INT(clCompileProgram, CL_INVALID_PROGRAM,
  (cl_program program, cl_uint num_devices, const cl_device_id* device_list, const char* options, cl_uint num_input_headers, const cl_program* input_headers, const char** header_include_names, void (CL_CALLBACK *pfn_notify)(cl_program, void*), void* user_data),
  (program, num_devices, device_list, options, num_input_headers, input_headers, header_include_names, pfn_notify, user_data))
OCL_CALL_PTR_ERR(cl_program, clLinkProgram,
  (cl_context context, cl_uint num_devices, const cl_device_id* device_list, const char* options, cl_uint num_input_programs, const cl_program* input_programs, void (CL_CALLBACK *pfn_notify)(cl_program, void*), void* user_data, cl_int* errcode_ret),
  (context, num_devices, device_list, options, num_input_programs, input_programs, pfn_notify, user_data, errcode_ret))
OCL_CALL_INT(clUnloadPlatformCompiler, CL_INVALID_PLATFORM, (cl_platform_id platform), (platform))
OCL_CALL_INT(clUnloadCompiler, CL_SUCCESS, (void), ())
OCL_CALL_INT(clGetProgramInfo, CL_INVALID_PROGRAM,
  (cl_program program, cl_program_info param_name, size_t param_value_size, void* param_value, size_t* param_value_size_ret),
  (program, param_name, param_value_size, param_value, param_value_size_ret))
OCL_CALL_INT(clGetProgramBuildInfo, CL_INVALID_PROGRAM,
  (cl_program program, cl_device_id device, cl_program_build_info param_name, size_t param_value_size, void* param_value, size_t* param_value_size_ret),
  (program, device, param_name, param_value_size, param_value, param_value_size_ret))

/* Kernel Object API */
OCL_CALL_PTR_ERR(cl_kernel, clCreateKernel,
  (cl_program program, const char* kernel_name, cl_int* errcode_ret),
  (program, kernel_name, errcode_ret))
OCL_CALL_INT(clCreateKernelsInProgram, CL_INVALID_PROGRAM,
  (cl_program program, cl_uint num_kernels, cl_kernel* kernels, cl_uint* num_kernels_ret),
  (program, num_kernels, kernels, num_kernels_ret))
OCL_CALL_INT(clRetainKernel, CL_INVALID_KERNEL, (cl_kernel kernel), (kernel))
OCL_CALL_INT(clReleaseKernel, CL_INVALID_KERNEL, (cl_kernel kernel), (kernel))
OCL_CALL_INT(clSetKernelArg, CL_INVALID_KERNEL,
  (cl_kernel kernel, cl_uint arg_index, size_t arg_size, const void* arg_value),
  (kernel, arg_index, arg_size, arg_value))
OCL_CALL_INT(clGetKernelInfo, CL_INVALID_KERNEL,
  (cl_kernel kernel, cl_kernel_info param_name, size_t param_value_size, void* param_value, size_t* param_value_size_ret),
  (kernel, param_name, param_value_size, param_value, param_value_size_ret))
OCL_CALL_INT(clGetKernelArgInfo, CL_INVALID_KERNEL,
  (cl_kernel kernel, cl_uint arg_indx, cl_kernel_arg_info param_name, size_t param_value_size, void* param_value, size_t* param_value_size_ret),
  (kernel, arg_indx, param_name, param_value_size, param_value, param_value_size_ret))
OCL_CALL_INT(clGetKernelWorkGroupInfo, CL_INVALID_KERNEL,
  (cl_kernel kernel, cl_device_id device, cl_kernel_work_group_info param_name, size_t param_value_size, void* param_value, size_t* param_value_size_ret),
  (kernel, device, param_name, param_value_size, param_value, param_value_size_ret))

/* Event Object API */
OCL_CALL_INT(clWaitForEvents, CL_INVALID_EVENT, (cl_uint num_events, const cl_event* event_list), (num_events, event_list))
OCL_CALL_INT(clGetEventInfo, CL_INVALID_EVENT,
  (cl_event event, cl_event_info param_name, size_t param_value_size, void* param_value, size_t* param_value_size_ret),
  (event, param_name, param_value_size, param_value, param_value_size_ret))
OCL_CALL_PTR_ERR(cl_event, clCreateUserEvent, (cl_context context, cl_int* errcode_ret), (context, errcode_ret))
OCL_CALL_INT(clRetainEvent, CL_INVALID_EVENT, (cl_event event), (event))
OCL_CALL_INT(clReleaseEvent, CL_INVALID_EVENT, (cl_event event), (event))
OCL_CALL_INT(clSetUserEventStatus, CL_INVALID_EVENT, (cl_event event, cl_int execution_status), (event, execution_status))
OCL_CALL_INT(clSetEventCallback, CL_INVALID_EVENT,
  (cl_event event, cl_int command_exec_callback_type, void (CL_CALLBACK *pfn_notify)(cl_event, cl_int, void*), void* user_data),
  (event, command_exec_callback_type, pfn_notify, user_data))
OCL_CALL_INT(clGetEventProfilingInfo, CL_INVALID_EVENT,
  (cl_event event, cl_profiling_info param_name, size_t param_value_size, void* param_value, size_t* param_value_size_ret),
  (event, param_name, param_value_size, param_value, param_value_size_ret))

/* Flush and Finish API */
OCL_CALL_INT(clFlush, CL_INVALID_COMMAND_QUEUE, (cl_command_queue command_queue), (command_queue))
OCL_CALL_INT(clFinish, CL_INVALID_COMMAND_QUEUE, (cl_command_queue command_queue), (command_queue))

/* Enqueued Commands API */
OCL_CALL_INT(clEnqueueReadBuffer, CL_INVALID_COMMAND_QUEUE,
  (cl_command_queue command_queue, cl_mem buffer, cl_bool blocking_read, size_t offset, size_t size, void* ptr, cl_uint num_events_in_wait_list, const cl_event* event_wait_list, cl_event* event),
  (command_queue, buffer, blocking_read, offset, size, ptr, num_events_in_wait_list, event_wait_list, event))
OCL_CALL_INT(clEnqueueReadBufferRect, CL_INVALID_COMMAND_QUEUE,
  (cl_command_queue command_queue, cl_mem buffer, cl_bool blocking_read, const size_t* buffer_origin, const size_t* host_origin, const size_t* region, size_t buffer_row_pitch, size_t buffer_slice_pitch, size_t host_row_pitch, size_t host_slice_pitch, void* ptr, cl_uint num_events_in_wait_list, const cl_event* event_wait_list, cl_event* event),
  (command_queue, buffer, blocking_read, buffer_origin, host_origin, region, buffer_row_pitch, buffer_slice_pitch, host_row_pitch, host_slice_pitch, ptr, num_events_in_wait_list, event_wait_list, event))
OCL_CALL_INT(clEnqueueWriteBuffer, CL_INVALID_COMMAND_QUEUE,
  (cl_command_queue command_queue, cl_mem buffer, cl_bool blocking_write, size_t offset, size_t size, const void* ptr, cl_uint num_events_in_wait_list, const cl_event* event_wait_list, cl_event* event),
  (command_queue, buffer, blocking_write, offset, size, ptr, num_events_in_wait_list, event_wait_list, event))
OCL_CALL_INT(clEnqueueWriteBufferRect, CL_INVALID_COMMAND_QUEUE,
  (cl_command_queue command_queue, cl_mem buffer, cl_bool blocking_write, const size_t* buffer_origin, const size_t* host_origin, const size_t* region, size_t buffer_row_pitch, size_t buffer_slice_pitch, size_t host_row_pitch, size_t host_slice_pitch, const void* ptr, cl_uint num_events_in_wait_list, const cl_event* event_wait_list, cl_event* event),
  (command_queue, buffer, blocking_write, buffer_origin, host_origin, region, buffer_row_pitch, buffer_slice_pitch, host_row_pitch, host_slice_pitch, ptr, num_events_in_wait_list, event_wait_list, event))
OCL_CALL_INT(clEnqueueFillBuffer, CL_INVALID_COMMAND_QUEUE,
  (cl_command_queue command_queue, cl_mem buffer, const void* pattern, size_t pattern_size, size_t offset, size_t size, cl_uint num_events_in_wait_list, const cl_event* event_wait_list, cl_event* event),
  (command_queue, buffer, pattern, pattern_size, offset, size, num_events_in_wait_list, event_wait_list, event))
OCL_CALL_INT(clEnqueueCopyBuffer, CL_INVALID_COMMAND_QUEUE,
  (cl_command_queue command_queue, cl_mem src_buffer, cl_mem dst_buffer, size_t src_offset, size_t dst_offset, size_t size, cl_uint num_events_in_wait_list, const cl_event* event_wait_list, cl_event* event),
  (command_queue, src_buffer, dst_buffer, src_offset, dst_offset, size, num_events_in_wait_list, event_wait_list, event))
OCL_CALL_INT(clEnqueueCopyBufferRect, CL_INVALID_COMMAND_QUEUE,
  (cl_command_queue command_queue, cl_mem src_buffer, cl_mem dst_buffer, const size_t* src_origin, const size_t* dst_origin, const size_t* region, size_t src_row_pitch, size_t src_slice_pitch, size_t dst_row_pitch, size_t dst_slice_pitch, cl_uint num_events_in_wait_list, const cl_event* event_wait_list, cl_event* event),
  (command_queue, src_buffer, dst_buffer, src_origin, dst_origin, region, src_row_pitch, src_slice_pitch, dst_row_pitch, dst_slice_pitch, num_events_in_wait_list, event_wait_list, event))
OCL_CALL_PTR_ERR(void*, clEnqueueMapBuffer,
  (cl_command_queue command_queue, cl_mem buffer, cl_bool blocking_map, cl_map_flags map_flags, size_t offset, size_t size, cl_uint num_events_in_wait_list, const cl_event* event_wait_list, cl_event* event, cl_int* errcode_ret),
  (command_queue, buffer, blocking_map, map_flags, offset, size, num_events_in_wait_list, event_wait_list, event, errcode_ret))
OCL_CALL_INT(clEnqueueUnmapMemObject, CL_INVALID_COMMAND_QUEUE,
  (cl_command_queue command_queue, cl_mem memobj, void* mapped_ptr, cl_uint num_events_in_wait_list, const cl_event* event_wait_list, cl_event* event),
  (command_queue, memobj, mapped_ptr, num_events_in_wait_list, event_wait_list, event))
OCL_CALL_INT(clEnqueueMigrateMemObjects, CL_INVALID_COMMAND_QUEUE,
  (cl_command_queue command_queue, cl_uint num_mem_objects, const cl_mem* mem_objects, cl_mem_migration_flags flags, cl_uint num_events_in_wait_list, const cl_event* event_wait_list, cl_event* event),
  (command_queue, num_mem_objects, mem_objects, flags, num_events_in_wait_list, event_wait_list, event))
OCL_CALL_INT(clEnqueueNDRangeKernel, CL_INVALID_COMMAND_QUEUE,
  (cl_command_queue command_queue, cl_kernel kernel, cl_uint work_dim, const size_t* global_work_offset, const size_t* global_work_size, const size_t* local_work_size, cl_uint num_events_in_wait_list, const cl_event* event_wait_list, cl_event* event),
  (command_queue, kernel, work_dim, global_work_offset, global_work_size, local_work_size, num_events_in_wait_list, event_wait_list, event))
OCL_CALL_INT(clEnqueueTask, CL_INVALID_COMMAND_QUEUE,
  (cl_command_queue command_queue, cl_kernel kernel, cl_uint num_events_in_wait_list, const cl_event* event_wait_list, cl_event* event),
  (command_queue, kernel, num_events_in_wait_list, event_wait_list, event))
OCL_CALL_INT(clEnqueueNativeKernel, CL_INVALID_COMMAND_QUEUE,
  (cl_command_queue command_queue, void (CL_CALLBACK *user_func)(void*), void* args, size_t cb_args, cl_uint num_mem_objects, const cl_mem* mem_list, const void** args_mem_loc, cl_uint num_events_in_wait_list, const cl_event* event_wait_list, cl_event* event),
  (command_queue, user_func, args, cb_args, num_mem_objects, mem_list, args_mem_loc, num_events_in_wait_list, event_wait_list, event))
OCL_CALL_INT(clEnqueueMarkerWithWaitList, CL_INVALID_COMMAND_QUEUE,
  (cl_command_queue command_queue, cl_uint num_events_in_wait_list, const cl_event* event_wait_list, cl_event* event),
  (command_queue, num_events_in_wait_list, event_wait_list, event))
OCL_CALL_INT(clEnqueueBarrierWithWaitList, CL_INVALID_COMMAND_QUEUE,
  (cl_command_queue command_queue, cl_uint num_events_in_wait_list, const cl_event* event_wait_list, cl_event* event),
  (command_queue, num_events_in_wait_list, event_wait_list, event))
OCL_CALL_INT(clEnqueueMarker, CL_INVALID_COMMAND_QUEUE, (cl_command_queue command_queue, cl_event* event), (command_queue, event))
OCL_CALL_INT(clEnqueueBarrier, CL_INVALID_COMMAND_QUEUE, (cl_command_queue command_queue), (command_queue))
OCL_CALL_INT(clEnqueueWaitForEvents, CL_INVALID_COMMAND_QUEUE, (cl_command_queue command_queue, cl_uint num_events, const cl_event* event_list), (command_queue, num_events, event_list))

/* Extension Function Access */
OCL_CALL_PTR(void*, clGetExtensionFunctionAddressForPlatform,
  (cl_platform_id platform, const char* func_name), (platform, func_name))
OCL_CALL_PTR(void*, clGetExtensionFunctionAddress,
  (const char* func_name), (func_name))
